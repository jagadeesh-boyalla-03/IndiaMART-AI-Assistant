/**
 * Module G: Unified Ticketing Service
 * Every chat and email gets a ticket ID in `tickets` and messages in `ticket_messages`.
 * Automatically masks phone numbers and emails in `masked_text` for safe logging.
 */

function maskPII(text) {
  if (!text) return '';
  return text
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[EMAIL_HIDDEN]')
    .replace(/(\+91[\-\s]?)?[6-9]\d{9}/g, '[PHONE_HIDDEN]');
}

async function createTicket(db, { channel = 'chat', userType = 'buyer', supplierId = null, requirementId = null, status = 'open' }) {
  const [res] = await db.execute(
    `INSERT INTO tickets (channel, user_type, supplier_id, requirement_id, status)
     VALUES (?, ?, ?, ?, ?)`,
    [channel, userType, supplierId, requirementId, status]
  );
  return res.insertId;
}

async function addTicketMessage(db, { ticketId, senderType, messageText, isDraft = false, draftStatus = 'none' }) {
  const maskedText = maskPII(messageText);
  const [res] = await db.execute(
    `INSERT INTO ticket_messages (ticket_id, sender_type, message_text, masked_text, is_draft, draft_status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [ticketId, senderType, messageText, maskedText, Boolean(isDraft), draftStatus]
  );
  return res.insertId;
}

async function updateTicketStatus(db, ticketId, status, requirementId = null) {
  if (requirementId !== null) {
    await db.execute(
      `UPDATE tickets SET status = ?, requirement_id = ? WHERE ticket_id = ?`,
      [status, requirementId, ticketId]
    );
  } else {
    await db.execute(`UPDATE tickets SET status = ? WHERE ticket_id = ?`, [status, ticketId]);
  }
}

async function getTicketHistory(db, ticketId) {
  const [rows] = await db.execute(
    `SELECT sender_type, message_text, created_at
     FROM ticket_messages
     WHERE ticket_id = ?
     ORDER BY message_id ASC`,
    [ticketId]
  );
  return rows;
}

module.exports = {
  maskPII,
  createTicket,
  addTicketMessage,
  updateTicketStatus,
  getTicketHistory,
};
