/**
 * Module E: Supplier Chat Service (Logged-in Suppliers)
 * - Strictly scoped to the logged-in supplierId (never exposes or modifies another supplier's data).
 * - Answers how-to questions from Knowledge Brain & Skills.
 * - Answers questions about the supplier's own requirements (pending, accepted, closed).
 * - Previews & confirms listing updates (saving old & new text in `listing_changes`).
 * - Previews & confirms quotes for accepted requirements, notifying the buyer.
 */

const { callAIWithFallback } = require('./aiProviderService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const { createTicket, addTicketMessage, updateTicketStatus, getTicketHistory } = require('./ticketService');

const ALLOWED_LISTING_FIELDS = ['about', 'products', 'min_order_quantity', 'website'];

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

  if (supRows.length === 0) {
    throw new Error('Supplier not found');
  }

  const [matches] = await db.execute(
    `SELECT rm.match_id, rm.requirement_id, rm.match_status, rm.quote_amount,
            r.product_needed, r.quantity, r.city
     FROM requirement_matches rm
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.supplier_id = ?
     ORDER BY rm.updated_at DESC`,
    [supplierId]
  );

  return { supplier: supRows[0], matches };
}

async function handleSupplierChat(db, { supplierId, ticketId = null, message }) {
  if (!supplierId) {
    throw new Error('Supplier authentication required');
  }

  if (!ticketId) {
    ticketId = await createTicket(db, {
      channel: 'chat',
      userType: 'supplier',
      supplierId,
      status: 'open',
    });
  }

  await addTicketMessage(db, { ticketId, senderType: 'user', messageText: message });

  const [{ supplier, matches }, knowledge, { rules, skills }, history] = await Promise.all([
    getSupplierContext(db, supplierId),
    searchKnowledge(db, message, 4),
    getActiveRulesAndSkills(db),
    getTicketHistory(db, ticketId),
  ]);

  const counts = matches.reduce((acc, m) => {
    acc[m.match_status] = (acc[m.match_status] || 0) + 1;
    return acc;
  }, {});

  const matchesSummary = matches
    .slice(0, 10)
    .map((m) => `- Match #${m.match_id} (Req #${m.requirement_id}): ${m.product_needed}, Qty ${m.quantity}, ${m.city} -> Status: ${m.match_status}${m.quote_amount ? `, Quote: ₹${m.quote_amount}` : ''}`)
    .join('\n');

  const systemPrompt = `You are IndiaMART's AI assistant for logged-in supplier: ${supplier.company} (ID: ${supplier.supplier_id}).
SECURITY: Only discuss THIS supplier's own data. Never reveal or modify any other supplier's data.

SUPPLIER PROFILE:
- Name: ${supplier.first_name} ${supplier.last_name}
- Company: ${supplier.company} (${supplier.plan_name}, ${supplier.city})
- Category: ${supplier.category_name}
- Products: ${supplier.products}
- MOQ: ${supplier.min_order_quantity}
- Website: ${supplier.website}
- About: ${supplier.about}

REQUIREMENT COUNTS: ${JSON.stringify(counts)}
RECENT MATCHES:
${matchesSummary || 'No matches yet.'}

ACTIVE RULES:
${rules.map((r) => `- ${r.rule_text}`).join('\n') || 'None'}

ACTIVE SKILLS:
${skills.map((s) => `${s.skill_name}:\n${s.steps_text}`).join('\n\n') || 'None'}

KNOWLEDGE BRAIN:
${knowledge.map((k) => `[Source: ${k.source_label}]\n${k.content}`).join('\n\n') || 'None'}`;

  const messages = history.slice(-10).map((m) => ({
    role: m.sender_type === 'user' ? 'user' : 'assistant',
    content: m.message_text,
  }));

  const aiResult = await callAIWithFallback(db, { ticketId, messages, systemPrompt });
  await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: aiResult.text });
  await updateTicketStatus(db, ticketId, 'answered');

  return {
    ticketId,
    reply: aiResult.text,
    provider: aiResult.provider,
    model: aiResult.model_name,
  };
}

async function confirmListingUpdate(db, { loggedInSupplierId, targetSupplierId, fieldName, newValue }) {
  if (Number(loggedInSupplierId) !== Number(targetSupplierId)) {
    const err = new Error('Forbidden: You cannot modify another supplier’s data.');
    err.statusCode = 403;
    throw err;
  }

  if (!ALLOWED_LISTING_FIELDS.includes(fieldName)) {
    throw new Error(`Invalid field: ${fieldName}. Allowed: ${ALLOWED_LISTING_FIELDS.join(', ')}`);
  }

  const [rows] = await db.execute(
    `SELECT ${fieldName} AS old_value FROM suppliers WHERE supplier_id = ?`,
    [loggedInSupplierId]
  );
  if (rows.length === 0) throw new Error('Supplier not found');

  const oldValue = rows[0].old_value != null ? String(rows[0].old_value) : '';

  await db.execute(
    `UPDATE suppliers SET ${fieldName} = ? WHERE supplier_id = ?`,
    [newValue, loggedInSupplierId]
  );

  await db.execute(
    `INSERT INTO listing_changes (supplier_id, field_name, old_value, new_value)
     VALUES (?, ?, ?, ?)`,
    [loggedInSupplierId, fieldName, oldValue, String(newValue)]
  );

  return {
    success: true,
    fieldName,
    oldValue,
    newValue,
    message: `Updated ${fieldName} successfully.`,
  };
}

async function confirmAndSendQuote(db, { loggedInSupplierId, requirementId, quoteAmount }) {
  const [rows] = await db.execute(
    `SELECT rm.match_id, rm.match_status, r.buyer_name, r.email AS buyer_email, r.product_needed
     FROM requirement_matches rm
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.supplier_id = ? AND rm.requirement_id = ?`,
    [loggedInSupplierId, requirementId]
  );

  if (rows.length === 0) {
    const err = new Error('Forbidden: Requirement match not found for your account.');
    err.statusCode = 403;
    throw err;
  }

  const match = rows[0];
  if (match.match_status !== 'accepted') {
    throw new Error(`Cannot send quote: match status is '${match.match_status}' (must be 'accepted').`);
  }

  await db.execute(
    `UPDATE requirement_matches SET quote_amount = ? WHERE match_id = ?`,
    [quoteAmount, match.match_id]
  );

  return {
    success: true,
    matchId: match.match_id,
    requirementId,
    quoteAmount,
    buyerEmail: match.buyer_email,
    message: `Quote of ₹${quoteAmount} saved for Requirement #${requirementId} (${match.product_needed}) and queued for email to ${match.buyer_email}.`,
  };
}

module.exports = {
  getSupplierContext,
  handleSupplierChat,
  confirmListingUpdate,
  confirmAndSendQuote,
};
