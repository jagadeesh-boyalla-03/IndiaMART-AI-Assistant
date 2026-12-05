/**
 * Sends email through the Gmail API over HTTPS (port 443).
 * Use it where outgoing SMTP ports are blocked (for example Render's free plan):
 *   MAIL_TRANSPORT=gmail_api, GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, EMAIL_USER.
 * Get the refresh token once with `npm run gmail:token`.
 * Mail goes out from your real Gmail address; In-Reply-To / References and the "Re:" subject keep
 * replies in the same Gmail thread, exactly as with SMTP.
 */
const nodemailer = require('nodemailer');

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const TIMEOUT_MS = 20000;

let cachedToken = null; // { value, expiresAt }

function isGmailApiConfigured() {
  return Boolean(process.env.GMAIL_CLIENT_ID && process.env.GMAIL_CLIENT_SECRET && process.env.GMAIL_REFRESH_TOKEN);
}

async function getAccessToken() {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.value;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GMAIL_CLIENT_ID,
      client_secret: process.env.GMAIL_CLIENT_SECRET,
      refresh_token: process.env.GMAIL_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Gmail sign-in failed (${res.status}): ${data.error_description || data.error || 'no access token'}. Run "npm run gmail:token" again.`);
  }
  cachedToken = { value: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
  return cachedToken.value;
}

/** Builds the full MIME message (same headers nodemailer would send over SMTP). */
async function buildRawMessage({ from, to, subject, text, headers }) {
  const composer = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  const info = await composer.sendMail({ from, to, subject, text, headers });
  return { raw: info.message, messageId: info.messageId };
}

async function sendViaGmailApi({ from, to, subject, text, headers = {}, threadId = null }) {
  const { raw, messageId } = await buildRawMessage({ from, to, subject, text, headers });
  const token = await getAccessToken();
  const res = await fetch(SEND_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    // threadId files the reply under the original conversation in our own Gmail (headers alone are not enough there).
    body: JSON.stringify(threadId ? { raw: Buffer.from(raw).toString('base64url'), threadId } : { raw: Buffer.from(raw).toString('base64url') }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) cachedToken = null;
    throw new Error(`Gmail API send failed (${res.status}): ${(data.error && data.error.message) || 'unknown error'}`);
  }
  return { sent: true, messageId, gmailId: data.id, gmailThreadId: data.threadId };
}

function resetTokenCache() {
  cachedToken = null;
}

module.exports = { isGmailApiConfigured, getAccessToken, buildRawMessage, sendViaGmailApi, resetTokenCache };
