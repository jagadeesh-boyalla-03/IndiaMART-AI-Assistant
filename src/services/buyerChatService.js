/**
 * Module D: Buyer Chat Service
 * - Answers in English or Hindi (matching the buyer's language).
 * - Uses Knowledge Brain (with sources & dates) + active Rules & Skills.
 * - Suggests real suppliers (same city first, then plan priority, with MOQ).
 * - Never invents suppliers, prices, or phone numbers.
 * - Creates requirements in chat ONLY after buyer confirms, then runs matching.
 */

const { callAIWithFallback } = require('./aiProviderService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const { matchRequirement } = require('./matchingService');
const { createTicket, addTicketMessage, updateTicketStatus, getTicketHistory } = require('./ticketService');

async function findRealSuppliers(db, { query, city = '' }) {
  const [rows] = await db.execute(
    `SELECT s.supplier_id, s.company, s.city, s.products, s.min_order_quantity,
            c.category_name, mp.plan_name, mp.priority
     FROM suppliers s
     JOIN categories c ON s.category_id = c.category_id
     JOIN membership_plans mp ON s.plan_id = mp.plan_id
     WHERE s.status = 'active'
       AND (LOWER(s.products) LIKE ? OR LOWER(c.category_name) LIKE ?)
     ORDER BY (LOWER(s.city) = LOWER(?)) DESC, mp.priority ASC
     LIMIT 5`,
    [`%${query.toLowerCase()}%`, `%${query.toLowerCase()}%`, city]
  );
  return rows;
}

async function handleBuyerChat(db, { ticketId = null, message, city = '' }) {
  if (!ticketId) {
    ticketId = await createTicket(db, { channel: 'chat', userType: 'buyer', status: 'open' });
  }

  await addTicketMessage(db, { ticketId, senderType: 'user', messageText: message });

  const [knowledge, { rules, skills }, suppliers, history] = await Promise.all([
    searchKnowledge(db, message, 4),
    getActiveRulesAndSkills(db),
    findRealSuppliers(db, { query: message, city }),
    getTicketHistory(db, ticketId),
  ]);

  const rulesText = rules.map((r) => `- ${r.rule_text}`).join('\n');
  const skillsText = skills.map((s) => `Skill "${s.skill_name}":\n${s.steps_text}`).join('\n\n');
  const knowledgeText = knowledge
    .map((k) => `[Source: ${k.source_label} | Updated: ${new Date(k.updated_at).toISOString().split('T')[0]}]\n${k.content}`)
    .join('\n\n');
  const suppliersText = suppliers
    .map((s) => `- ${s.company} (${s.city}, ${s.plan_name}) | Category: ${s.category_name} | Products: ${s.products} | MOQ: ${s.min_order_quantity}`)
    .join('\n');

  const systemPrompt = `You are IndiaMART's helpful AI assistant for buyers.
Reply in the SAME language as the buyer (English or Hindi).
If you use Knowledge Brain info, mention the source name.
Never invent a supplier, price, phone number, or email.

ACTIVE RULES (MUST OBEY):
${rulesText || 'None'}

ACTIVE SKILLS:
${skillsText || 'None'}

REAL MATCHING SUPPLIERS FROM DATABASE:
${suppliersText || 'No exact supplier match found for this query.'}

KNOWLEDGE BRAIN:
${knowledgeText || 'No matching knowledge articles.'}`;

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
    sources: knowledge.map((k) => ({ source: k.source_label, updated_at: k.updated_at })),
    suppliers,
  };
}

async function confirmAndCreateRequirement(db, { ticketId, buyerName, email, phone, productNeeded, quantity, city, categoryId }) {
  const [res] = await db.execute(
    `INSERT INTO requirements (buyer_name, email, phone, product_needed, quantity, city, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [buyerName, email, phone, productNeeded, quantity, city, categoryId]
  );

  const requirementId = res.insertId;
  const matches = await matchRequirement(db, requirementId);

  if (ticketId) {
    await updateTicketStatus(db, ticketId, 'answered', requirementId);
    await addTicketMessage(db, {
      ticketId,
      senderType: 'system',
      messageText: `Requirement #${requirementId} created and matched with ${matches.length} suppliers.`,
    });
  }

  return {
    requirementId,
    matchesCount: matches.length,
    message: `Your requirement #${requirementId} has been saved and matched with ${matches.length} suppliers.`,
  };
}

module.exports = {
  handleBuyerChat,
  confirmAndCreateRequirement,
};
