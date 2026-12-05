/**
 * Module F1: Connected inbox (Gmail or any IMAP + SMTP mailbox).
 * Polls the inbox over IMAP for unread emails, hands each one to processInboundEmail,
 * then marks it as read. Uses the same EMAIL_USER / EMAIL_PASS as SMTP sending.
 * For Gmail: IMAP_HOST=imap.gmail.com, SMTP_HOST=smtp.gmail.com and a Google App Password.
 */

const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const { processInboundEmail } = require('./emailService');

let polling = false;
let timer = null;
let lastRun = null;

function imapConfigured() {
  const user = process.env.EMAIL_USER || process.env.SMTP_USER;
  const pass = process.env.EMAIL_PASS || process.env.SMTP_PASSWORD;
  return Boolean(user && pass && String(process.env.IMAP_ENABLED || 'true').toLowerCase() !== 'false');
}

/** Converts a parsed email (mailparser output) into the processInboundEmail payload. */
/** Gmail's IMAP X-GM-THRID is a decimal number; the Gmail API uses the same id written in hex. */
function gmailThreadIdToHex(value) {
  if (value === undefined || value === null || value === '') return null;
  try {
    return BigInt(String(value)).toString(16);
  } catch {
    return null;
  }
}

function toInboundPayload(parsed, fallbackId, imapThreadId = null) {
  const refs = Array.isArray(parsed.references)
    ? parsed.references
    : parsed.references
      ? String(parsed.references).split(/\s+/).filter(Boolean)
      : [];
  const messageIdHeader = parsed.messageId || fallbackId;
  return {
    messageIdHeader,
    inReplyTo: parsed.inReplyTo || null,
    threadId: refs[0] || parsed.inReplyTo || messageIdHeader,
    sender: parsed.from && parsed.from.value && parsed.from.value[0] ? parsed.from.value[0].address : '',
    recipient: parsed.to && parsed.to.value && parsed.to.value[0] ? parsed.to.value[0].address : '',
    subject: parsed.subject || '(no subject)',
    bodyText: (parsed.text || '').trim(),
    gmailThreadId: gmailThreadIdToHex(imapThreadId),
  };
}

async function pollInbox(db, log = console.log) {
  if (!imapConfigured()) return { checked: 0, processed: 0, skipped: 'IMAP not configured' };
  if (polling) return { checked: 0, processed: 0, skipped: 'Poll already running' };
  polling = true;

  const user = process.env.EMAIL_USER || process.env.SMTP_USER;
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.gmail.com',
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user, pass: process.env.EMAIL_PASS || process.env.SMTP_PASSWORD },
    logger: false,
  });

  const result = { checked: 0, processed: 0, errors: [] };
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = await client.search({ seen: false }, { uid: true });
      for (const uid of uids || []) {
        result.checked += 1;
        try {
          // threadId = Gmail's X-GM-THRID (ignored by servers that are not Gmail)
          const msg = await client.fetchOne(uid, { source: true, threadId: true }, { uid: true });
          const parsed = await simpleParser(msg.source);
          const payload = toInboundPayload(parsed, `<uid-${uid}@${user}>`, msg.threadId);
          const fromSelf = payload.sender.toLowerCase() === String(user).toLowerCase();
          if (!fromSelf && payload.sender) {
            await processInboundEmail(db, payload);
            result.processed += 1;
          }
          await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
        } catch (err) {
          result.errors.push(`UID ${uid}: ${err.message}`);
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (err) {
    result.errors.push(err.message);
  } finally {
    polling = false;
    lastRun = new Date().toISOString();
  }
  if (result.errors.length) log(`Inbox poll errors: ${result.errors.join('; ')}`);
  return result;
}

function startInboxPolling(db, log = console.log) {
  if (!imapConfigured() || timer) return false;
  const seconds = Math.max(30, Number(process.env.EMAIL_POLL_SECONDS || 60));
  timer = setInterval(() => pollInbox(db, log).catch((e) => log(`Inbox poll failed: ${e.message}`)), seconds * 1000);
  timer.unref();
  pollInbox(db, log).catch((e) => log(`Inbox poll failed: ${e.message}`));
  log(`Inbox polling every ${seconds}s as ${process.env.EMAIL_USER || process.env.SMTP_USER}`);
  return true;
}

function inboxStatus() {
  return { configured: imapConfigured(), polling: Boolean(timer), lastRun };
}

module.exports = { gmailThreadIdToHex, toInboundPayload, pollInbox, startInboxPolling, inboxStatus, imapConfigured };
