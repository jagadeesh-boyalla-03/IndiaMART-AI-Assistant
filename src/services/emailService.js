/**
 * Module F: Email Assistant Service
 * - Processes inbound customer emails (via IMAP/Gmail or webhook).
 * - Drafts replies from Knowledge Brain + active Rules & Skills.
 * - Auto-sends safe general questions if AI is confident; queues others as drafts.
 * - Keeps replies in the same thread (in_reply_to, thread_id, same subject).
 * - Never sends the same reply twice (has_replied deduplication).
 */

const { callAIWithFallback } = require('./aiProviderService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const { createTicket, addTicketMessage, updateTicketStatus } = require('./ticketService');

async function processInboundEmail(db, { messageIdHeader, inReplyTo = null, threadId = null, sender, recipient, subject, bodyText }) {
  // Deduplication: never process or reply to the same email twice
  const [existing] = await db.execute(
    `SELECT email_id, has_replied FROM emails WHERE message_id_header = ?`,
    [messageIdHeader]
  );
  if (existing.length > 0) {
    return { skipped: true, reason: 'Duplicate email already processed', emailId: existing[0].email_id };
  }

  const effectiveThreadId = threadId || messageIdHeader;
  const ticketId = await createTicket(db, { channel: 'email', userType: 'buyer', status: 'open' });

  const [inRes] = await db.execute(
    `INSERT INTO emails (ticket_id, message_id_header, in_reply_to, thread_id, sender, recipient, subject, body_text, direction, has_replied)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inbound', FALSE)`,
    [ticketId, messageIdHeader, inReplyTo, effectiveThreadId, sender, recipient, subject, bodyText]
  );
  const inboundEmailId = inRes.insertId;

  await addTicketMessage(db, { ticketId, senderType: 'user', messageText: `Subject: ${subject}\n\n${bodyText}` });

  const [knowledge, { rules }] = await Promise.all([
    searchKnowledge(db, `${subject} ${bodyText}`, 4),
    getActiveRulesAndSkills(db),
  ]);

  const systemPrompt = `You are IndiaMART's Email Assistant.
Write a polite, helpful reply using ONLY the Knowledge Brain below.
At the very first line, output either "SAFE_AUTO_SEND: YES" (only if this is a simple, general FAQ question you are 100% sure about) or "SAFE_AUTO_SEND: NO" (for anything involving quotes, complaints, accounts, or uncertainty).

ACTIVE RULES:
${rules.map((r) => `- ${r.rule_text}`).join('\n') || 'None'}

KNOWLEDGE BRAIN:
${knowledge.map((k) => `[Source: ${k.source_label}]\n${k.content}`).join('\n\n') || 'No matching knowledge.'}`;

  const aiResult = await callAIWithFallback(db, {
    ticketId,
    messages: [{ role: 'user', content: `Subject: ${subject}\n\n${bodyText}` }],
    systemPrompt,
  });

  const lines = aiResult.text.split('\n');
  const firstLine = (lines[0] || '').toUpperCase();
  const autoSend = firstLine.includes('SAFE_AUTO_SEND: YES');
  const draftBody = lines[0].toUpperCase().startsWith('SAFE_AUTO_SEND')
    ? lines.slice(1).join('\n').trim()
    : aiResult.text.trim();

  if (autoSend) {
    await sendEmailReply(db, {
      inboundEmailId,
      ticketId,
      inReplyTo: messageIdHeader,
      threadId: effectiveThreadId,
      sender: recipient,
      recipient: sender,
      subject,
      bodyText: draftBody,
    });
    return { ticketId, inboundEmailId, status: 'auto_sent', reply: draftBody };
  }

  const draftMessageId = await addTicketMessage(db, {
    ticketId,
    senderType: 'ai',
    messageText: draftBody,
    isDraft: true,
    draftStatus: 'pending',
  });
  await updateTicketStatus(db, ticketId, 'needs_human');

  return { ticketId, inboundEmailId, draftMessageId, status: 'draft_pending', draft: draftBody };
}

async function sendEmailReply(db, { inboundEmailId, ticketId, inReplyTo, threadId, sender, recipient, subject, bodyText }) {
  // Check has_replied to prevent double-sending
  if (inboundEmailId) {
    const [rows] = await db.execute(`SELECT has_replied FROM emails WHERE email_id = ?`, [inboundEmailId]);
    if (rows.length > 0 && rows[0].has_replied) {
      throw new Error('Reply already sent for this email');
    }
  }

  const outboundMsgId = `<reply-${Date.now()}-${Math.random().toString(36).slice(2)}@indiamart-ai.local>`;

  await db.execute(
    `INSERT INTO emails (ticket_id, message_id_header, in_reply_to, thread_id, sender, recipient, subject, body_text, direction, has_replied)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outbound', TRUE)`,
    [ticketId, outboundMsgId, inReplyTo, threadId, sender, recipient, subject, bodyText]
  );

  if (inboundEmailId) {
    await db.execute(`UPDATE emails SET has_replied = TRUE WHERE email_id = ?`, [inboundEmailId]);
  }

  await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: bodyText, isDraft: false, draftStatus: 'approved' });
  await updateTicketStatus(db, ticketId, 'answered');

  return { outboundMsgId, threadId, subject };
}

module.exports = {
  processInboundEmail,
  sendEmailReply,
};
