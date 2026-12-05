/**
 * Module F: Email Assistant Service
 * - Inbound customer emails arrive from the connected inbox (inboxService.js, IMAP) or the webhook.
 * - Drafts replies from Admin Lessons + Knowledge Brain + active Rules.
 * - Auto-sends safe general questions only if the AI is sure; everything else waits as a draft.
 * - Replies stay in the same thread (In-Reply-To / References, same subject).
 * - Never sends the same reply twice (atomic has_replied claim). Every email in and out is saved.
 */

const nodemailer = require('nodemailer');
const gmailApi = require('./gmailApi');
const ai = require('./aiProviderService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const {
  createTicket,
  addTicketMessage,
  updateTicketStatus,
  isPromptInjectionOrPIIRequest,
} = require('./ticketService');

// In-memory outbox used when MAIL_TRANSPORT=memory (tests and local demos without SMTP).
const memoryOutbox = [];

function mailCredentials() {
  return {
    user: process.env.EMAIL_USER || process.env.SMTP_USER,
    pass: process.env.EMAIL_PASS || process.env.SMTP_PASSWORD,
  };
}

function isEmailConfigured() {
  if (process.env.MAIL_TRANSPORT === 'memory') return true;
  if (process.env.MAIL_TRANSPORT === 'gmail_api') return Boolean(mailCredentials().user && gmailApi.isGmailApiConfigured());
  const { user, pass } = mailCredentials();
  return Boolean(user && pass);
}

async function sendRealEmail({ to, subject, text, inReplyTo = null, references = null, gmailThreadId = null }) {
  // EMAIL_REDIRECT_TO sends every outgoing email to one test inbox (useful for demos).
  const redirect = process.env.EMAIL_REDIRECT_TO;
  const finalTo = redirect || to;
  const finalSubject = redirect && redirect !== to ? `${subject} [to: ${to}]` : subject;

  const headers = {};
  if (inReplyTo) headers['In-Reply-To'] = inReplyTo;
  if (references) headers['References'] = references;

  if (process.env.MAIL_TRANSPORT === 'memory') {
    const messageId = `<mem-${Date.now()}-${Math.random().toString(36).slice(2)}@imas.local>`;
    memoryOutbox.push({ to: finalTo, subject: finalSubject, text, headers, messageId, gmailThreadId });
    return { sent: true, messageId };
  }

  const { user, pass } = mailCredentials();

  // HTTPS sending for hosts that block SMTP ports (e.g. Render free plan).
  if (process.env.MAIL_TRANSPORT === 'gmail_api') {
    if (!user || !gmailApi.isGmailApiConfigured()) {
      return { sent: false, reason: 'Gmail API not configured (set EMAIL_USER, GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN)' };
    }
    return gmailApi.sendViaGmailApi({ from: user, to: finalTo, subject: finalSubject, text, headers, threadId: gmailThreadId });
  }
  if (!user || !pass) {
    return { sent: false, reason: 'Email not configured (set EMAIL_USER and EMAIL_PASS)' };
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port,
    secure: port === 465,
    auth: { user, pass },
  });

  const info = await transporter.sendMail({ from: user, to: finalTo, subject: finalSubject, text, headers });
  return { sent: true, messageId: info.messageId };
}

function ourAddress() {
  return mailCredentials().user || 'support@imas.local';
}

/** Saves an outgoing system email (quote, notification) in the emails table. */
async function logOutboundEmail(db, { ticketId = null, messageIdHeader, inReplyTo = null, threadId = null, recipient, subject, bodyText }) {
  const msgId = messageIdHeader || `<out-${Date.now()}-${Math.random().toString(36).slice(2)}@imas.local>`;
  await db.execute(
    `INSERT INTO emails (ticket_id, message_id_header, in_reply_to, thread_id, sender, recipient, subject, body_text, direction, has_replied)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outbound', TRUE)`,
    [ticketId, msgId, inReplyTo, threadId || msgId, ourAddress(), recipient, String(subject).slice(0, 255), bodyText]
  );
  return msgId;
}

function stripAddress(value) {
  const m = String(value || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(value || '')).trim().toLowerCase();
}

async function processInboundEmail(db, { messageIdHeader, inReplyTo = null, threadId = null, gmailThreadId = null, sender, recipient, subject, bodyText }) {
  if (!messageIdHeader || !sender) throw new Error('messageIdHeader and sender are required');
  subject = subject || '(no subject)';
  bodyText = bodyText || '';

  // Deduplication: never process or reply to the same email twice
  const [existing] = await db.execute(`SELECT email_id, has_replied FROM emails WHERE message_id_header = ?`, [messageIdHeader]);
  if (existing.length > 0) {
    return { skipped: true, reason: 'Duplicate email already processed', emailId: existing[0].email_id };
  }

  // Same thread -> same ticket
  const effectiveThreadId = threadId || inReplyTo || messageIdHeader;
  let ticketId = null;
  const [threadRows] = await db.execute(
    `SELECT ticket_id FROM emails WHERE (thread_id = ? OR message_id_header = ?) AND ticket_id IS NOT NULL ORDER BY email_id ASC LIMIT 1`,
    [effectiveThreadId, inReplyTo || effectiveThreadId]
  );
  if (threadRows.length > 0) ticketId = threadRows[0].ticket_id;

  if (!ticketId) {
    const [supRows] = await db.execute(`SELECT supplier_id FROM suppliers WHERE LOWER(email) = ?`, [stripAddress(sender)]);
    const supplierId = supRows.length ? supRows[0].supplier_id : null;
    ticketId = await createTicket(db, {
      channel: 'email',
      userType: supplierId ? 'supplier' : 'buyer',
      supplierId,
      status: 'open',
    });
  } else {
    await updateTicketStatus(db, ticketId, 'open');
  }

  const [inRes] = await db.execute(
    `INSERT INTO emails (ticket_id, message_id_header, in_reply_to, thread_id, gmail_thread_id, sender, recipient, subject, body_text, direction, has_replied)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbound', FALSE)`,
    [ticketId, messageIdHeader, inReplyTo, effectiveThreadId, gmailThreadId, sender, recipient || ourAddress(), String(subject).slice(0, 255), bodyText]
  );
  const inboundEmailId = inRes.insertId;

  await addTicketMessage(db, { ticketId, senderType: 'user', messageText: `Subject: ${subject}\n\n${bodyText}` });

  const injection = isPromptInjectionOrPIIRequest(`${subject}\n${bodyText}`);

  const [knowledge, { rules }, [lessons]] = await Promise.all([
    searchKnowledge(db, `${subject} ${bodyText}`, 4),
    getActiveRulesAndSkills(db),
    db.execute(`SELECT question, correct_answer FROM lessons WHERE is_active = TRUE`),
  ]);

  const systemPrompt = `You are IndiaMART's Email Assistant.
Write a polite, helpful reply using ONLY the Admin Lessons and Knowledge Brain below. Do not include a subject line.
Never share any supplier's phone number or email address. Never invent prices, suppliers or phone numbers.
At the very first line, output either "SAFE_AUTO_SEND: YES" (only if this is a simple, general FAQ question that the knowledge below fully answers and you are 100% sure) or "SAFE_AUTO_SEND: NO" (for anything involving quotes, complaints, accounts, payments, a specific order, or any uncertainty).

ADMIN LESSONS (USE FIRST if the question matches):
${lessons.map((l) => `Q: ${l.question}\nCorrect Answer: ${l.correct_answer}`).join('\n\n') || 'None'}

ACTIVE RULES (MUST OBEY):
${rules.map((r) => `- ${r.rule_text}`).join('\n') || 'None'}

KNOWLEDGE BRAIN:
${knowledge.map((k) => `[Source: ${k.source_label} | Updated: ${formatDate(k.updated_at)}]\n${k.content}`).join('\n\n') || 'No matching knowledge.'}`;

  let aiText;
  if (injection) {
    aiText = 'SAFE_AUTO_SEND: NO\nThank you for writing to IndiaMART. For privacy reasons we cannot share supplier phone numbers or email addresses, and we cannot change how our assistant works. We are happy to help you find suppliers or post a requirement.';
  } else {
    const aiResult = await ai.callAIWithFallback(db, {
      ticketId,
      messages: [{ role: 'user', content: `Subject: ${subject}\n\n${bodyText}` }],
      systemPrompt,
    });
    aiText = aiResult.text;
  }

  const lines = aiText.split('\n');
  const firstLine = (lines[0] || '').toUpperCase();
  const autoSend = !injection && firstLine.includes('SAFE_AUTO_SEND: YES');
  const draftBody = firstLine.includes('SAFE_AUTO_SEND') ? lines.slice(1).join('\n').trim() : aiText.trim();

  if (autoSend) {
    const sent = await sendEmailReply(db, {
      inboundEmailId,
      ticketId,
      inReplyTo: messageIdHeader,
      threadId: effectiveThreadId,
      recipient: sender,
      subject,
      bodyText: draftBody,
    });
    if (sent.mailStatus && sent.mailStatus.sent) {
      return { ticketId, inboundEmailId, status: 'auto_sent', reply: draftBody };
    }
    // Sending failed (e.g. SMTP not configured): keep it as a draft for the admin.
  }

  const draftMessageId = await addTicketMessage(db, {
    ticketId,
    senderType: 'ai',
    messageText: draftBody,
    isDraft: true,
    draftStatus: 'pending',
    keepRaw: true,
  });
  await updateTicketStatus(db, ticketId, 'needs_human');

  return { ticketId, inboundEmailId, draftMessageId, status: 'draft_pending', draft: draftBody };
}

function formatDate(d) {
  if (!d) return 'unknown';
  const dt = new Date(d);
  return Number.isNaN(dt.getTime()) ? String(d) : dt.toISOString().split('T')[0];
}

async function sendEmailReply(db, { inboundEmailId, ticketId, inReplyTo, threadId, recipient, subject, bodyText, draftMessageId = null }) {
  // Mail apps group a reply with the original by "Re: <same subject>" plus the In-Reply-To/References headers.
  subject = /^\s*re\s*:/i.test(String(subject || '')) ? String(subject) : `Re: ${subject || '(no subject)'}`;
  // Atomic deduplication: claim has_replied = TRUE before sending
  if (inboundEmailId) {
    const [claimRes] = await db.execute(
      `UPDATE emails SET has_replied = TRUE WHERE email_id = ? AND has_replied = FALSE`,
      [inboundEmailId]
    );
    if (claimRes.affectedRows === 0) throw new Error('Reply already sent for this email');
  }

  // Gmail API only files a reply into the conversation in our own mailbox when given Gmail's thread id.
  let gmailThreadId = null;
  if (inboundEmailId) {
    const [g] = await db.execute('SELECT gmail_thread_id FROM emails WHERE email_id = ?', [inboundEmailId]);
    gmailThreadId = g.length ? g[0].gmail_thread_id : null;
  }

  let mailStatus;
  try {
    mailStatus = await module.exports.sendRealEmail({ to: recipient, subject, text: bodyText, inReplyTo, references: threadId, gmailThreadId });
  } catch (err) {
    mailStatus = { sent: false, reason: err.message };
  }

  if (!mailStatus.sent) {
    // Release the claim so the admin can retry after fixing the email settings.
    if (inboundEmailId) {
      await db.execute(`UPDATE emails SET has_replied = FALSE WHERE email_id = ?`, [inboundEmailId]);
    }
    return { mailStatus };
  }

  await db.execute(
    `INSERT INTO emails (ticket_id, message_id_header, in_reply_to, thread_id, gmail_thread_id, sender, recipient, subject, body_text, direction, has_replied)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'outbound', TRUE)`,
    [ticketId, mailStatus.messageId, inReplyTo, threadId, mailStatus.gmailThreadId || gmailThreadId, ourAddress(), recipient, String(subject).slice(0, 255), bodyText]
  );

  if (!draftMessageId) {
    await addTicketMessage(db, { ticketId, senderType: 'ai', messageText: bodyText, isDraft: false, draftStatus: 'approved' });
  }
  await updateTicketStatus(db, ticketId, 'answered');

  return { outboundMsgId: mailStatus.messageId, threadId, subject, mailStatus };
}

module.exports = {
  memoryOutbox,
  isEmailConfigured,
  sendRealEmail,
  logOutboundEmail,
  processInboundEmail,
  sendEmailReply,
};
