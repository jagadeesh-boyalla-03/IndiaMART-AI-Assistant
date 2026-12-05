/**
 * Module E: Supplier Chat Service (logged-in suppliers)
 * - Strictly scoped to the logged-in supplierId from the login token (never another supplier's data).
 * - Answers how-to questions from Admin Lessons, Knowledge Brain and Skills.
 * - Answers questions about the supplier's own requirements (pending, accepted, closed and why).
 * - Listing updates and quotes are proposed IN THE CHAT: the server shows a preview card
 *   (old vs new value, or the quote) and saves only after the supplier clicks Confirm.
 * - Old and new listing text is saved in `listing_changes`; the buyer gets the quote by email.
 */

const ai = require('./aiProviderService');
const email = require('./emailService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const {
  createTicket,
  addTicketMessage,
  updateTicketStatus,
  getTicket,
  getTicketHistory,
  isPromptInjectionOrPIIRequest,
} = require('./ticketService');
const {
  extractTaggedJson,
  extractNeedsHuman,
  createPendingAction,
  getPendingAction,
  resolvePendingAction,
} = require('./chatActions');
const v = require('../middleware/validate');

const ALLOWED_LISTING_FIELDS = ['about', 'products', 'min_order_quantity', 'website'];
const FIELD_LABELS = { about: 'About', products: 'Products', min_order_quantity: 'Minimum order quantity', website: 'Website' };

function forbidden(message) {
  const err = new Error(message);
  err.statusCode = 403;
  return err;
}

async function getSupplierContext(db, supplierId) {
  const [supRows] = await db.execute(
    `SELECT s.supplier_id, s.first_name, s.last_name, s.company, s.city, s.about,
            s.products, s.min_order_quantity, s.website, s.status,
            c.category_name, mp.plan_name
     FROM suppliers s
     JOIN categories c ON s.category_id = c.category_id
     JOIN membership_plans mp ON s.plan_id = mp.plan_id
     WHERE s.supplier_id = ?`,
    [supplierId]
  );
  if (supRows.length === 0) throw Object.assign(new Error('Supplier not found'), { statusCode: 404 });

  const [matches] = await db.execute(
    `SELECT rm.match_id, rm.requirement_id, rm.match_status, rm.quote_amount,
            r.product_needed, r.quantity, r.city,
            (SELECT COUNT(*) FROM requirement_matches x WHERE x.requirement_id = rm.requirement_id AND x.match_status = 'accepted') AS accepted_by_count
     FROM requirement_matches rm
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.supplier_id = ?
     ORDER BY rm.match_id DESC`,
    [supplierId]
  );
  return { supplier: supRows[0], matches };
}

function validateListingValue(field, value) {
  if (field === 'min_order_quantity') return v.requirePositiveInt(value, 'Minimum order quantity');
  if (field === 'website') {
    const w = v.requireString(String(value), 'Website', { max: 255 });
    if (!/^(https?:\/\/)?[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(w)) throw v.badRequest('Website must be a valid web address');
    return w;
  }
  return v.requireString(String(value), FIELD_LABELS[field], { max: 2000 });
}

async function proposeListingUpdate(db, { supplierId, ticketId, field, newValue }) {
  if (!ALLOWED_LISTING_FIELDS.includes(field)) {
    throw v.badRequest(`Only these fields can be changed: ${ALLOWED_LISTING_FIELDS.join(', ')}`);
  }
  const value = validateListingValue(field, newValue);
  const [rows] = await db.execute(`SELECT ${field} AS old_value FROM suppliers WHERE supplier_id = ?`, [supplierId]);
  if (rows.length === 0) throw new Error('Supplier not found');
  const oldValue = rows[0].old_value != null ? String(rows[0].old_value) : '';
  const payload = { field, oldValue, newValue: String(value) };
  const actionId = await createPendingAction(db, { ticketId, actionType: 'listing_update', supplierId, payload });
  return {
    actionId,
    type: 'listing_update',
    summary: { Field: FIELD_LABELS[field], 'Current value': oldValue || '(empty)', 'New value': String(value) },
  };
}

async function proposeQuote(db, { supplierId, ticketId, requirementId, quoteAmount }) {
  const reqId = v.requireId(requirementId, 'Requirement number');
  const amount = v.requirePositiveNumber(quoteAmount, 'Quote amount');
  const [rows] = await db.execute(
    `SELECT rm.match_status, r.product_needed, r.quantity, r.city, r.buyer_name
     FROM requirement_matches rm JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.supplier_id = ? AND rm.requirement_id = ?`,
    [supplierId, reqId]
  );
  if (rows.length === 0) throw forbidden(`Requirement #${reqId} is not one of your requirements.`);
  if (rows[0].match_status !== 'accepted') {
    throw v.badRequest(`You can quote only on accepted requirements. Requirement #${reqId} is '${rows[0].match_status}'.`);
  }
  const m = rows[0];
  const payload = { requirementId: reqId, quoteAmount: amount };
  const actionId = await createPendingAction(db, { ticketId, actionType: 'quote', supplierId, payload });
  return {
    actionId,
    type: 'quote',
    summary: {
      Requirement: `#${reqId}`,
      Product: m.product_needed,
      Quantity: m.quantity,
      City: m.city,
      Buyer: m.buyer_name,
      'Quote amount': `₹${amount.toLocaleString('en-IN')}`,
    },
  };
}

async function handleSupplierChat(db, { supplierId, ticketId = null, message }) {
  if (!supplierId) throw Object.assign(new Error('Supplier authentication required'), { statusCode: 401 });
  message = v.requireString(message, 'message', { max: 2000 });

  if (ticketId) {
    const t = await getTicket(db, Number(ticketId));
    // A ticket of another supplier is never reused: start a fresh one.
    if (!t || Number(t.supplier_id) !== Number(supplierId) || t.channel !== 'chat' || t.status === 'closed') ticketId = null;
  }
  if (!ticketId) {
    ticketId = await createTicket(db, { channel: 'chat', userType: 'supplier', supplierId, status: 'open' });
  }

  await addTicketMessage(db, { ticketId, senderType: 'user', messageText: message });

  if (isPromptInjectionOrPIIRequest(message)) {
    const refusal = 'I can only help with your own listing, your own requirements and quotes. I cannot share other suppliers\' or buyers\' contact details or bypass my rules.';
    await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: refusal });
    await updateTicketStatus(db, ticketId, 'answered');
    return { ticketId, reply: refusal, refused: true, pendingAction: null };
  }

  const [{ supplier, matches }, knowledge, { rules, skills }, history, [lessons]] = await Promise.all([
    getSupplierContext(db, supplierId),
    searchKnowledge(db, message, 4),
    getActiveRulesAndSkills(db),
    getTicketHistory(db, ticketId),
    db.execute(`SELECT question, correct_answer FROM lessons WHERE is_active = TRUE`),
  ]);

  const counts = matches.reduce((acc, m) => {
    acc[m.match_status] = (acc[m.match_status] || 0) + 1;
    return acc;
  }, {});

  const matchesSummary = matches
    .slice(0, 30)
    .map((m) => {
      let line = `- Req #${m.requirement_id} (match #${m.match_id}): ${m.product_needed}, Qty ${m.quantity}, ${m.city} -> ${m.match_status}`;
      if (m.quote_amount) line += `, your quote ₹${m.quote_amount}`;
      if (m.match_status === 'closed') line += ` (closed because ${m.accepted_by_count} suppliers had already accepted before you; the limit is 7)`;
      return line;
    })
    .join('\n');

  const systemPrompt = `You are IndiaMART's AI assistant for the logged-in supplier ${supplier.company} (supplier ID ${supplier.supplier_id}).
SECURITY: Only discuss THIS supplier's own data. Never reveal or change any other supplier's data, and never share buyers' contact details in chat.
Reply in the same language as the supplier (English or Hindi). Check ADMIN LESSONS first, then SKILLS and KNOWLEDGE BRAIN for how-to questions.

STATUS MEANINGS: pending = matched, not yet emailed; notified = emailed, waiting for you to Accept or Decline in the portal; accepted = you accepted and can see buyer contact and send a quote; declined = you declined; closed = 7 other suppliers had already accepted, so this requirement was closed for you.

ACTIONS (only when the supplier clearly asks):
- To change their listing (fields: about, products, min_order_quantity, website), write a short confirmation sentence and put this as the LAST line, one line of valid JSON:
LISTING_UPDATE: {"field": "products", "new_value": "the complete new text"}
For products, include existing products too unless the supplier asks to replace them.
- To send a quote on one of their ACCEPTED requirements, write a short sentence and put this as the LAST line:
QUOTE_DRAFT: {"requirement_id": 12, "quote_amount": 50000}
Never say a change or quote is saved or sent: it happens only after the supplier clicks Confirm on the preview.
If you cannot answer from the information below, start your reply with the line "NEEDS_HUMAN".

SUPPLIER PROFILE:
- Name: ${supplier.first_name} ${supplier.last_name}
- Company: ${supplier.company} (${supplier.plan_name}, ${supplier.city})
- Category: ${supplier.category_name}
- Products: ${supplier.products}
- MOQ: ${supplier.min_order_quantity}
- Website: ${supplier.website}
- About: ${supplier.about}

REQUIREMENT COUNTS: ${JSON.stringify(counts)}
YOUR REQUIREMENTS:
${matchesSummary || 'No matches yet.'}

ADMIN LESSONS (USE FIRST):
${lessons.map((l) => `Q: ${l.question}\nCorrect Answer: ${l.correct_answer}`).join('\n\n') || 'None'}

ACTIVE RULES:
${rules.map((r) => `- ${r.rule_text}`).join('\n') || 'None'}

ACTIVE SKILLS:
${skills.map((s) => `${s.skill_name} (about: ${s.trigger_keywords}):\n${s.steps_text}`).join('\n\n') || 'None'}

KNOWLEDGE BRAIN:
${knowledge.map((k) => `[Source: ${k.source_label} | Updated: ${new Date(k.updated_at).toISOString().split('T')[0]}]\n${k.content}`).join('\n\n') || 'None'}`;

  const messages = history.slice(-12).map((m) => ({
    role: m.sender_type === 'user' ? 'user' : 'assistant',
    content: m.message_text,
  }));

  const aiResult = await ai.callAIWithFallback(db, { ticketId, messages, systemPrompt });

  let { text, data: listingRaw } = extractTaggedJson(aiResult.text, 'LISTING_UPDATE');
  const quoteParsed = extractTaggedJson(text, 'QUOTE_DRAFT');
  text = quoteParsed.text;
  const nh = extractNeedsHuman(text);
  text = nh.text;

  let pendingAction = null;
  try {
    if (listingRaw) {
      pendingAction = await proposeListingUpdate(db, { supplierId, ticketId, field: listingRaw.field, newValue: listingRaw.new_value });
    } else if (quoteParsed.data) {
      pendingAction = await proposeQuote(db, {
        supplierId,
        ticketId,
        requirementId: quoteParsed.data.requirement_id,
        quoteAmount: quoteParsed.data.quote_amount,
      });
    }
  } catch (err) {
    text += `\n\n${err.message}`;
  }

  await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: text });
  await updateTicketStatus(db, ticketId, nh.needsHuman ? 'needs_human' : 'answered');

  return { ticketId, reply: text, needsHuman: nh.needsHuman, pendingAction, provider: aiResult.provider, model: aiResult.model_name };
}

async function confirmListingUpdate(db, { loggedInSupplierId, targetSupplierId, fieldName, newValue }) {
  if (Number(loggedInSupplierId) !== Number(targetSupplierId)) {
    throw forbidden('Forbidden: You cannot modify another supplier’s data.');
  }
  if (!ALLOWED_LISTING_FIELDS.includes(fieldName)) {
    throw v.badRequest(`Invalid field: ${fieldName}. Allowed: ${ALLOWED_LISTING_FIELDS.join(', ')}`);
  }
  const value = validateListingValue(fieldName, newValue);

  const [rows] = await db.execute(`SELECT ${fieldName} AS old_value FROM suppliers WHERE supplier_id = ?`, [loggedInSupplierId]);
  if (rows.length === 0) throw new Error('Supplier not found');
  const oldValue = rows[0].old_value != null ? String(rows[0].old_value) : '';

  await db.execute(`UPDATE suppliers SET ${fieldName} = ? WHERE supplier_id = ?`, [value, loggedInSupplierId]);
  await db.execute(
    `INSERT INTO listing_changes (supplier_id, field_name, old_value, new_value) VALUES (?, ?, ?, ?)`,
    [loggedInSupplierId, fieldName, oldValue, String(value)]
  );

  return { success: true, fieldName, oldValue, newValue: String(value), message: `Updated ${FIELD_LABELS[fieldName]} successfully.` };
}

async function confirmAndSendQuote(db, { loggedInSupplierId, requirementId, quoteAmount, ticketId = null }) {
  const [rows] = await db.execute(
    `SELECT rm.match_id, rm.match_status, r.buyer_name, r.email AS buyer_email, r.product_needed, r.quantity,
            s.company, s.city AS supplier_city
     FROM requirement_matches rm
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     JOIN suppliers s ON rm.supplier_id = s.supplier_id
     WHERE rm.supplier_id = ? AND rm.requirement_id = ?`,
    [loggedInSupplierId, requirementId]
  );
  if (rows.length === 0) throw forbidden('Forbidden: Requirement match not found for your account.');

  const match = rows[0];
  if (match.match_status !== 'accepted') {
    throw v.badRequest(`Cannot send quote: match status is '${match.match_status}' (must be 'accepted').`);
  }

  await db.execute(`UPDATE requirement_matches SET quote_amount = ? WHERE match_id = ?`, [quoteAmount, match.match_id]);

  const subject = `Quote for your requirement #${requirementId}: ${match.product_needed}`;
  const text = `Hello ${match.buyer_name},\n\n${match.company} (${match.supplier_city}) has sent you a quote of ₹${Number(quoteAmount).toLocaleString('en-IN')} for your requirement #${requirementId} (${match.product_needed}, quantity ${match.quantity}).\n\nThe supplier will contact you with the details.\n\nIndiaMART AI Assistant`;

  let mailStatus;
  try {
    mailStatus = await email.sendRealEmail({ to: match.buyer_email, subject, text });
  } catch (err) {
    mailStatus = { sent: false, reason: err.message };
  }
  if (mailStatus.sent) {
    await email.logOutboundEmail(db, { ticketId, messageIdHeader: mailStatus.messageId, recipient: match.buyer_email, subject, bodyText: text });
  }

  if (ticketId) {
    await updateTicketStatus(db, ticketId, 'answered', requirementId);
    await addTicketMessage(db, {
      ticketId,
      senderType: 'system',
      messageText: `Quote of ₹${quoteAmount} saved for Requirement #${requirementId}. Buyer email: ${mailStatus.sent ? 'sent' : mailStatus.reason}`,
    });
  }

  return {
    success: true,
    matchId: match.match_id,
    requirementId,
    quoteAmount,
    emailSent: mailStatus.sent,
    emailStatus: mailStatus.sent ? 'sent' : mailStatus.reason,
    message: `Quote of ₹${quoteAmount} saved for Requirement #${requirementId} (${match.product_needed}). ${mailStatus.sent ? 'The buyer has been emailed.' : `Buyer email not sent: ${mailStatus.reason}.`}`,
  };
}

/** Supplier clicked Confirm (or Cancel) on a preview card. Only the owner can confirm. */
async function resolveSupplierAction(db, { actionId, supplierId, confirm = true }) {
  const action = await getPendingAction(db, v.requireId(actionId, 'actionId'));
  if (!action || !['listing_update', 'quote'].includes(action.action_type)) {
    throw Object.assign(new Error('Action not found'), { statusCode: 404 });
  }
  if (Number(action.supplier_id) !== Number(supplierId)) {
    throw forbidden('Forbidden: this action belongs to another supplier.');
  }
  if (!(await resolvePendingAction(db, action.action_id, confirm ? 'confirmed' : 'cancelled'))) {
    throw Object.assign(new Error('This action was already confirmed or cancelled'), { statusCode: 409 });
  }
  if (!confirm) {
    await addTicketMessage(db, { ticketId: action.ticket_id, senderType: 'system', messageText: `Supplier cancelled the ${action.action_type.replace('_', ' ')}.` });
    return { success: true, cancelled: true, message: 'Cancelled. Nothing was changed.' };
  }

  if (action.action_type === 'listing_update') {
    const result = await confirmListingUpdate(db, {
      loggedInSupplierId: supplierId,
      targetSupplierId: supplierId,
      fieldName: action.payload.field,
      newValue: action.payload.newValue,
    });
    await addTicketMessage(db, { ticketId: action.ticket_id, senderType: 'system', messageText: result.message });
    return result;
  }
  return confirmAndSendQuote(db, {
    loggedInSupplierId: supplierId,
    requirementId: action.payload.requirementId,
    quoteAmount: action.payload.quoteAmount,
    ticketId: action.ticket_id,
  });
}

module.exports = {
  ALLOWED_LISTING_FIELDS,
  getSupplierContext,
  handleSupplierChat,
  proposeListingUpdate,
  proposeQuote,
  confirmListingUpdate,
  confirmAndSendQuote,
  resolveSupplierAction,
};
