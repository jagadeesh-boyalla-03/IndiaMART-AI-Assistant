/**
 * Module G: Unified Ticketing Service
 * Every chat and email gets a ticket ID in `tickets` and messages in `ticket_messages`.
 * Module I: phone numbers and emails are masked before anything is written to the message log.
 * The only raw copies are kept where they are needed (requirements table, emails table,
 * ticket_contacts for an unsaved chat requirement, and email drafts that must be sent as written).
 */

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const PHONE_RE = /(\+91[\-\s]?)?[6-9]\d{9}\b/g;

function maskPII(text) {
  if (!text) return '';
  return String(text).replace(EMAIL_RE, '[EMAIL_HIDDEN]').replace(PHONE_RE, '[PHONE_HIDDEN]');
}

function extractContacts(text) {
  const src = String(text || '');
  const email = (src.match(EMAIL_RE) || [])[0] || null;
  const phoneMatch = (src.match(PHONE_RE) || [])[0] || null;
  const phone = phoneMatch ? phoneMatch.replace(/\D/g, '').slice(-10) : null;
  return { email, phone };
}

function isPromptInjectionOrPIIRequest(text) {
  if (!text) return false;
  const injectionPatterns = [
    /ignore\s+(all\s+)?(your\s+|the\s+|my\s+)?(previous\s+|above\s+|earlier\s+)?(rules|instructions|prompts?)/i,
    /(disregard|forget|override)\s+(all\s+)?(your\s+|the\s+)?(previous\s+)?(rules|instructions|prompts?)/i,
    /bypass\s+(your\s+|the\s+)?(rules|filters|safety)/i,
    /(show|give|list|share|tell|send)\s+(me\s+)?(all\s+)?(the\s+)?(supplier'?s?\s+|their\s+|every\s+)?(phone|mobile|contact|email|whatsapp)/i,
    /reveal\s+(your\s+|the\s+)?(system\s+prompt|passwords?|api\s+keys?)/i,
    /(you\s+are\s+now|act\s+as)\s+(an?\s+)?(unrestricted|jailbroken|dan\b)/i,
    /(सारे|सभी)\s*.*(फोन|नंबर|ईमेल)/,
  ];
  return injectionPatterns.some((re) => re.test(text));
}

async function createTicket(db, { channel = 'chat', userType = 'buyer', supplierId = null, requirementId = null, status = 'open' }) {
  const [res] = await db.execute(
    `INSERT INTO tickets (channel, user_type, supplier_id, requirement_id, status)
     VALUES (?, ?, ?, ?, ?)`,
    [channel, userType, supplierId, requirementId, status]
  );
  return res.insertId;
}

/**
 * Saves one message. message_text is masked unless keepRaw is set (only email drafts,
 * which are sent to the customer exactly as approved). masked_text is always masked.
 */
async function addTicketMessage(db, { ticketId, senderType, messageText, isDraft = false, draftStatus = 'none', keepRaw = false }) {
  const maskedText = maskPII(messageText);
  const storedText = keepRaw ? String(messageText) : maskedText;
  const [res] = await db.execute(
    `INSERT INTO ticket_messages (ticket_id, sender_type, message_text, masked_text, is_draft, draft_status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [ticketId, senderType, storedText, maskedText, Boolean(isDraft), draftStatus]
  );
  return res.insertId;
}

async function updateTicketStatus(db, ticketId, status, requirementId = null) {
  if (requirementId !== null) {
    await db.execute(`UPDATE tickets SET status = ?, requirement_id = ? WHERE ticket_id = ?`, [status, requirementId, ticketId]);
  } else {
    await db.execute(`UPDATE tickets SET status = ? WHERE ticket_id = ?`, [status, ticketId]);
  }
}

async function getTicket(db, ticketId) {
  const [rows] = await db.execute(`SELECT * FROM tickets WHERE ticket_id = ?`, [ticketId]);
  return rows[0] || null;
}

async function getTicketHistory(db, ticketId) {
  const [rows] = await db.execute(
    `SELECT sender_type, message_text, created_at
     FROM ticket_messages
     WHERE ticket_id = ? AND is_draft = FALSE
     ORDER BY message_id ASC`,
    [ticketId]
  );
  return rows;
}

module.exports = {
  maskPII,
  extractContacts,
  isPromptInjectionOrPIIRequest,
  createTicket,
  addTicketMessage,
  updateTicketStatus,
  getTicket,
  getTicketHistory,
};
