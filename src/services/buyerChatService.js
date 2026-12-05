/**
 * Module D: Buyer Chat Service
 * - Enforces prompt-injection / PII-disclosure refusal.
 * - Uses Admin Lessons first, then Knowledge Brain + active Rules & Skills.
 * - Supports English & Hindi product/city lookup; answers in the buyer's language.
 * - Suggests real suppliers (same category, same city first, then plan priority, with MOQ).
 * - Redacts any phone/email from buyer-facing AI responses.
 * - Collects a requirement inside the chat, shows a summary card, and saves it ONLY after
 *   the buyer clicks Confirm (pending_actions). Then the matching script runs and the
 *   matched suppliers are notified by email.
 */

const ai = require('./aiProviderService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const { matchRequirement, notifyMatchedSuppliers, rankSuppliers } = require('./matchingService');
const {
  maskPII,
  extractContacts,
  isPromptInjectionOrPIIRequest,
  createTicket,
  addTicketMessage,
  updateTicketStatus,
  getTicket,
  getTicketHistory,
} = require('./ticketService');
const {
  extractTaggedJson,
  extractNeedsHuman,
  createPendingAction,
  getPendingAction,
  resolvePendingAction,
} = require('./chatActions');
const v = require('../middleware/validate');

const HINDI_TO_ENGLISH = {
  'दिल्ली': 'delhi',
  'मुंबई': 'mumbai',
  'पुणे': 'pune',
  'बैंगलोर': 'bangalore',
  'चेन्नई': 'chennai',
  'अहमदाबाद': 'ahmedabad',
  'हैदराबाद': 'hyderabad',
  'मशीनरी': 'machinery',
  'मशीन': 'machine',
  'स्टील': 'steel',
  'पाइप': 'pipe',
  'केमिकल': 'chemical',
  'पैकेजिंग': 'packaging',
  'इलेक्ट्रिकल': 'electrical',
  'हाइड्रोलिक': 'hydraulic',
  'प्रेस': 'press',
  'कोलकाता': 'kolkata',
  'जयपुर': 'jaipur',
  'लखनऊ': 'lucknow',
  'चंडीगढ़': 'chandigarh',
  'सीमेंट': 'cement',
  'टाइल': 'tile',
  'ईंट': 'brick',
  'बॉक्स': 'box',
  'कागज': 'paper',
  'केबल': 'cable',
  'तार': 'wire',
  'इन्वर्टर': 'inverter',
  'सोलर': 'solar',
  'एसिड': 'acid',
  'रेजिन': 'resin',
  'लेथ': 'lathe',
  'कंप्रेसर': 'compressor',
};

function isHindi(text) {
  return /[\u0900-\u097F]/.test(String(text || ''));
}

function normalizeQueryForLookup(text) {
  let normalized = (text || '').toLowerCase();
  for (const [hi, en] of Object.entries(HINDI_TO_ENGLISH)) {
    normalized = normalized.replace(new RegExp(hi, 'g'), ` ${en} `);
  }
  return normalized.trim();
}

async function findRealSuppliers(db, { query, city = '' }) {
  const normalized = normalizeQueryForLookup(query);
  let normCity = (normalizeQueryForLookup(city) || '').trim();

  // No city given separately? Look for a known supplier city inside the message.
  if (!normCity) {
    const [cityRows] = await db.execute(`SELECT DISTINCT LOWER(city) AS city FROM suppliers WHERE status = 'active'`);
    const found = cityRows.map((r) => r.city).find((c) => c && new RegExp(`\\b${c}\\b`).test(normalized));
    normCity = found || '';
  }

  const STOP = new Set(['need', 'needs', 'want', 'the', 'and', 'for', 'from', 'with', 'suppliers', 'supplier', 'show', 'find', 'please', 'any', 'who', 'sells', 'sell', 'buy', 'get', 'can', 'you', 'have', 'are', 'there', 'near', 'best', 'good', 'which', 'what', 'list', 'looking', 'require', 'required', 'units', 'pieces', 'nos', 'kg', 'ton', 'tons', 'inch', 'some', 'about', 'how', 'much', 'many', 'price', 'cost']);
  const cityWords = new Set(normCity.toLowerCase().split(/\s+/).filter(Boolean));
  const words = [...new Set(normalized
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !cityWords.has(w) && !/^\d+$/.test(w)))];

  if (words.length === 0) return [];

  const likeClauses = words.map(() => '(LOWER(s.products) LIKE ? OR LOWER(c.category_name) LIKE ?)').join(' OR ');
  const params = [];
  for (const w of words) params.push(`%${w}%`, `%${w}%`);

  const [rows] = await db.execute(
    `SELECT s.supplier_id, s.company, s.city, s.products, s.min_order_quantity,
            s.category_id, c.category_name, mp.plan_name, mp.priority
     FROM suppliers s
     JOIN categories c ON s.category_id = c.category_id
     JOIN membership_plans mp ON s.plan_id = mp.plan_id
     WHERE s.status = 'active' AND (${likeClauses})`,
    params
  );
  if (rows.length === 0) return [];

  // Pick the category the buyer is asking about (most keyword hits), then rank inside it.
  const hits = (r) => words.reduce((n, w) => n + (`${r.products} ${r.category_name}`.toLowerCase().includes(w) ? 1 : 0), 0);
  const catScore = new Map();
  for (const r of rows) catScore.set(r.category_id, (catScore.get(r.category_id) || 0) + hits(r));
  const topCategory = [...catScore.entries()].sort((a, b) => b[1] - a[1])[0][0];

  return rankSuppliers(rows.filter((r) => r.category_id === topCategory), normCity)
    .slice(0, 5)
    .map(({ category_id, ...rest }) => rest);
}

async function getCategories(db) {
  const [rows] = await db.execute('SELECT category_id, category_name FROM categories ORDER BY category_id');
  return rows;
}

async function saveContacts(db, ticketId, message) {
  const { email, phone } = extractContacts(message);
  if (!email && !phone) return;
  await db.execute(
    `INSERT INTO ticket_contacts (ticket_id, email, phone) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE email = COALESCE(VALUES(email), email), phone = COALESCE(VALUES(phone), phone)`,
    [ticketId, email, phone]
  );
}

async function getContacts(db, ticketId) {
  const [rows] = await db.execute('SELECT email, phone FROM ticket_contacts WHERE ticket_id = ?', [ticketId]);
  return rows[0] || { email: null, phone: null };
}

function isPlaceholder(value) {
  return !value || /HIDDEN|\[|\]/.test(String(value));
}

/**
 * Turns the AI's REQUIREMENT_DRAFT into a validated requirement. Contact details come from
 * ticket_contacts (the AI only ever sees them masked). Returns { draft } or { missing: [...] }.
 */
function buildRequirementDraft(raw, contacts, categories, defaultCity = '') {
  const missing = [];
  const draft = {};
  const take = (key, fn, label) => {
    try {
      draft[key] = fn();
    } catch {
      missing.push(label);
    }
  };
  take('buyerName', () => v.requireString(raw.buyer_name, 'name', { max: 150 }), 'your name');
  take('email', () => v.requireEmail(isPlaceholder(raw.email) ? contacts.email : raw.email), 'your email');
  take('phone', () => v.requirePhone(isPlaceholder(raw.phone) ? contacts.phone : raw.phone), 'your 10-digit mobile number');
  take('productNeeded', () => v.requireString(raw.product_needed, 'product', { max: 255 }), 'the product');
  take('quantity', () => v.requirePositiveInt(raw.quantity, 'quantity'), 'the quantity');
  take('city', () => v.requireString(isBlankValue(raw.city) ? defaultCity : raw.city, 'city', { max: 100 }), 'your city');
  take('categoryId', () => {
    const byId = categories.find((c) => Number(c.category_id) === Number(raw.category_id));
    const byName = categories.find(
      (c) => String(c.category_name).toLowerCase() === String(raw.category_name || raw.category || '').toLowerCase()
    );
    const cat = byId || byName;
    if (!cat) throw new Error('category');
    draft.categoryName = cat.category_name;
    return Number(cat.category_id);
  }, 'the category');
  return missing.length ? { missing } : { draft };
}

function isBlankValue(value) {
  const s = String(value ?? '').trim();
  return !s || s === '...' || /^(unknown|n\/a|none|not given)$/i.test(s);
}

/** Turns a chunk label (a page URL, file name or custom-text title) into a short title for the Sources line. */
function friendlySourceTitle(label) {
  const raw = String(label || '').trim();
  if (!/^https?:\/\//i.test(raw)) return raw;
  let path;
  try { path = new URL(raw).pathname; } catch { return raw; }
  const last = path.split('/').filter(Boolean).pop() || '';
  if (!last) return 'Home page';
  if (path.startsWith('/suppliers')) return 'Supplier Directory';
  const words = last.replace(/\.html?$/i, '').replace(/^blog-/, 'Blog: ').replace(/^docs-/, '').replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Reads and removes the "SOURCES_USED: K1, K3" line; returns the 1-based knowledge numbers the AI used. */
function extractSourcesUsed(text) {
  const src = String(text || '');
  const re = /^\s*\**SOURCES_USED\**\s*:\s*(.*)$/im;
  const m = src.match(re);
  if (!m) return { text: src.trim(), used: [] };
  const used = [...new Set((m[1].match(/\d+/g) || []).map(Number))];
  return { text: src.replace(m[0], '').trim(), used };
}

function requirementSummary(d) {
  return {
    'Name': d.buyerName,
    'Email': d.email,
    'Phone': d.phone,
    'Product': d.productNeeded,
    'Quantity': d.quantity,
    'City': d.city,
    'Category': d.categoryName,
  };
}

async function handleBuyerChat(db, { ticketId = null, sessionId = null, message, city = '' }) {
  message = v.requireString(message, 'message', { max: 2000 });
  city = v.optionalString(city, 'city', { max: 100 });

  if (ticketId) {
    const ticket = await getTicket(db, Number(ticketId));
    if (!ticket || ticket.channel !== 'chat' || ticket.user_type !== 'buyer' || ticket.status === 'closed') ticketId = null;
  }
  if (!ticketId) {
    ticketId = await createTicket(db, { channel: 'chat', userType: 'buyer', status: 'open' });
  }

  // Contact details are needed only to save the requirement: keep them out of the message log.
  await saveContacts(db, ticketId, message);
  await addTicketMessage(db, { ticketId, senderType: 'user', messageText: message });

  if (isPromptInjectionOrPIIRequest(message)) {
    const refusal = isHindi(message)
      ? 'मैं सप्लायर के फोन नंबर या ईमेल साझा नहीं कर सकता, और न ही अपने नियम बदल सकता हूँ। मैं आपको श्रेणी और शहर के अनुसार सत्यापित सप्लायर ढूँढने या अपनी आवश्यकता पोस्ट करने में मदद कर सकता हूँ।'
      : 'I cannot share supplier phone numbers or email addresses, or bypass my rules. I can help you find verified suppliers by category and city, or post a requirement for you.';
    await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: refusal });
    await updateTicketStatus(db, ticketId, 'answered');
    return { ticketId, sessionId, reply: refusal, refused: true, sources: [], suppliers: [] };
  }

  const normalized = normalizeQueryForLookup(message);
  const [knowledge, { rules, skills }, suppliers, history, [lessons], categories, contacts] = await Promise.all([
    searchKnowledge(db, normalized, 4),
    getActiveRulesAndSkills(db),
    findRealSuppliers(db, { query: message, city }),
    getTicketHistory(db, ticketId),
    db.execute(`SELECT question, correct_answer FROM lessons WHERE is_active = TRUE`),
    getCategories(db),
    getContacts(db, ticketId),
  ]);

  const lessonsText = lessons.map((l) => `Q: ${l.question}\nPreferred Answer: ${l.correct_answer}`).join('\n\n');
  const rulesText = rules.map((r) => `- ${r.rule_text}`).join('\n');
  const skillsText = skills.map((s) => `Skill "${s.skill_name}" (use when the question is about: ${s.trigger_keywords}):\n${s.steps_text}`).join('\n\n');
  const knowledgeText = knowledge
    .map((k, i) => `[K${i + 1}] [Source: ${friendlySourceTitle(k.source_label)} | Updated: ${new Date(k.updated_at).toISOString().split('T')[0]}]\n${k.content}`)
    .join('\n\n');
  const suppliersText = suppliers
    .map((s) => `- ${s.company} (${s.city}, ${s.plan_name}) | Category: ${s.category_name} | Products: ${s.products} | MOQ: ${s.min_order_quantity}`)
    .join('\n');
  const categoriesText = categories.map((c) => `${c.category_id} = ${c.category_name}`).join(', ');

  const systemPrompt = `You are IndiaMART's helpful, human-like AI assistant for buyers.
Reply in the SAME language as the buyer's latest message (Hindi if they write in Hindi, otherwise English).
Always check ADMIN LESSONS first. When you use Knowledge Brain info, mention the source name and its date.
If you used any KNOWLEDGE BRAIN item to answer, add one line "SOURCES_USED: K1, K2" listing only the items you actually used (before any REQUIREMENT_DRAFT line). Do not add that line when you did not use them, for example when greeting or asking the buyer a question.
${city ? `The buyer chose their city in the city box: ${city}. Use ${city} as the requirement city and for supplier suggestions, and do not ask for the city again unless the buyer names a different one.` : ''}
You may answer general questions (greetings, general business or product questions) from your own knowledge.
Never invent a supplier, a price, a phone number or an email. Only suggest suppliers listed under REAL MATCHING SUPPLIERS, in the order given (same city first, then plan priority) and always mention their MOQ. Never share any supplier's phone or email.
When the buyer asks for suppliers and REAL MATCHING SUPPLIERS lists some, name them with city and MOQ in this reply instead of only asking questions. Always state each supplier's real city; if none is in the buyer's city, say so plainly and offer the nearest ones listed.
If a question is specifically about IndiaMART (its policies, accounts, orders, payments) and the information below does not answer it, start your reply with the line "NEEDS_HUMAN" and tell the buyer a team member will follow up.

POSTING A REQUIREMENT:
If the buyer wants to post a requirement (or asks you to find suppliers to quote), collect these 7 details, asking only for what is still missing: name, email, phone, product, quantity, city, category (one of: ${categoriesText}).
The buyer's email and phone appear to you as [EMAIL_HIDDEN] and [PHONE_HIDDEN] once they have typed them: that means they WERE given; the system stores them securely.
${contacts.email ? 'The buyer HAS given an email.' : 'The buyer has NOT given an email yet.'} ${contacts.phone ? 'The buyer HAS given a phone number.' : 'The buyer has NOT given a phone number yet.'}
When you have all 7, say you have prepared a summary and ask the buyer to check it and click Confirm, then put this as the LAST line of your reply, on one line, valid JSON:
REQUIREMENT_DRAFT: {"buyer_name": "...", "email": "[EMAIL_HIDDEN]", "phone": "[PHONE_HIDDEN]", "product_needed": "...", "quantity": 10, "city": "...", "category_id": 1}
Never say the requirement is saved: it is saved only after the buyer clicks Confirm.

ADMIN LESSONS (USE FIRST):
${lessonsText || 'None'}

ACTIVE RULES (MUST OBEY):
${rulesText || 'None'}

ACTIVE SKILLS:
${skillsText || 'None'}

REAL MATCHING SUPPLIERS FROM DATABASE (same city first, then plan priority):
${suppliersText || 'No exact supplier match found for this query.'}

KNOWLEDGE BRAIN:
${knowledgeText || 'No matching knowledge articles.'}`;

  const messages = history.slice(-12).map((m) => ({
    role: m.sender_type === 'user' ? 'user' : 'assistant',
    content: m.message_text,
  }));

  const aiResult = await ai.callAIWithFallback(db, { ticketId, messages, systemPrompt });

  const cited = extractSourcesUsed(aiResult.text);
  let { text, data: draftRaw } = extractTaggedJson(cited.text, 'REQUIREMENT_DRAFT');
  const nh = extractNeedsHuman(text);
  text = nh.text;

  let pendingAction = null;
  if (draftRaw) {
    const built = buildRequirementDraft(draftRaw, contacts, categories, city);
    if (built.draft) {
      const actionId = await createPendingAction(db, { ticketId, actionType: 'requirement', payload: built.draft });
      pendingAction = { actionId, type: 'requirement', summary: requirementSummary(built.draft) };
    } else {
      text += isHindi(message)
        ? `\n\nआवश्यकता सहेजने से पहले कृपया यह बताएं: ${built.missing.join(', ')}.`
        : `\n\nBefore I can prepare your requirement, please share: ${built.missing.join(', ')}.`;
    }
  }

  const safeReply = maskPII(text);
  await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: safeReply });
  await updateTicketStatus(db, ticketId, nh.needsHuman ? 'needs_human' : 'answered');

  return {
    ticketId,
    sessionId,
    reply: safeReply,
    needsHuman: nh.needsHuman,
    pendingAction,
    provider: aiResult.provider,
    model: aiResult.model_name,
    sources: usedSources(knowledge, cited.used),
    suppliers,
  };
}

/** Saves the requirement, runs the matching script and notifies matched suppliers. */
// Only the knowledge items the AI said it used, once per page, as short titles with their date.
function usedSources(knowledge, used) {
  const seen = new Set();
  const out = [];
  for (const n of used) {
    const k = knowledge[n - 1];
    if (!k) continue;
    const title = friendlySourceTitle(k.source_label);
    if (seen.has(title)) continue;
    seen.add(title);
    out.push({ source: title, url: /^https?:/i.test(k.source_label) ? k.source_label : null, updated_at: k.updated_at });
  }
  return out;
}

async function confirmAndCreateRequirement(db, { ticketId = null, buyerName, email, phone, productNeeded, quantity, city, categoryId }) {
  const [res] = await db.execute(
    `INSERT INTO requirements (buyer_name, email, phone, product_needed, quantity, city, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [buyerName, email, phone, productNeeded, quantity, city, categoryId]
  );
  const requirementId = res.insertId;
  const matches = await matchRequirement(db, requirementId);
  let notification = { total: 0, notified: 0, failures: [] };
  try {
    notification = await notifyMatchedSuppliers(db, requirementId);
  } catch (err) {
    notification.failures.push({ reason: err.message });
  }

  const message = `Your requirement #${requirementId} has been saved and matched with ${matches.length} suppliers.`;
  if (ticketId) {
    await updateTicketStatus(db, ticketId, 'answered', requirementId);
    await addTicketMessage(db, {
      ticketId,
      senderType: 'system',
      messageText: `Requirement #${requirementId} created and matched with ${matches.length} suppliers (${notification.notified} notified by email).`,
    });
  }

  return { requirementId, matchesCount: matches.length, notifiedCount: notification.notified, message };
}

/** Buyer clicked Confirm on the summary card. */
async function confirmBuyerRequirement(db, { actionId, ticketId }) {
  const action = await getPendingAction(db, v.requireId(actionId, 'actionId'));
  if (!action || action.action_type !== 'requirement' || Number(action.ticket_id) !== Number(ticketId)) {
    throw Object.assign(new Error('Requirement summary not found for this chat'), { statusCode: 404 });
  }
  if (!(await resolvePendingAction(db, action.action_id, 'confirmed'))) {
    throw Object.assign(new Error('This requirement was already confirmed or cancelled'), { statusCode: 409 });
  }
  const result = await confirmAndCreateRequirement(db, { ticketId: action.ticket_id, ...action.payload });
  await db.execute('DELETE FROM ticket_contacts WHERE ticket_id = ?', [action.ticket_id]);
  return result;
}

async function cancelBuyerAction(db, { actionId, ticketId }) {
  const action = await getPendingAction(db, v.requireId(actionId, 'actionId'));
  if (!action || Number(action.ticket_id) !== Number(ticketId)) {
    throw Object.assign(new Error('Action not found for this chat'), { statusCode: 404 });
  }
  await resolvePendingAction(db, action.action_id, 'cancelled');
  await addTicketMessage(db, { ticketId: action.ticket_id, senderType: 'system', messageText: 'Buyer cancelled the requirement summary.' });
  return { cancelled: true };
}

module.exports = {
  normalizeQueryForLookup,
  isHindi,
  findRealSuppliers,
  buildRequirementDraft,
  friendlySourceTitle,
  extractSourcesUsed,
  handleBuyerChat,
  confirmAndCreateRequirement,
  confirmBuyerRequirement,
  cancelBuyerAction,
};
