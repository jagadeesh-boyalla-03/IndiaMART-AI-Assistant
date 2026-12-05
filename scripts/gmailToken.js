/**
 * One-time helper: gets a Gmail refresh token for MAIL_TRANSPORT=gmail_api.
 *   1. Put GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET (Google Cloud "Desktop app" OAuth client) in .env
 *   2. Run: npm run gmail:token
 *   3. Open the printed link, sign in with the Gmail account in EMAIL_USER, click Allow.
 * The refresh token is saved into .env as GMAIL_REFRESH_TOKEN (and printed once so you can copy it to Render).
 * Only the "send email" permission is requested.
 */
require('dotenv').config();
const fs = require('fs');
const http = require('http');
const path = require('path');

const PORT = 53682;
const REDIRECT = `http://127.0.0.1:${PORT}/oauth2callback`;
const SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const clientId = process.env.GMAIL_CLIENT_ID;
const clientSecret = process.env.GMAIL_CLIENT_SECRET;

if (!clientId || !clientSecret) {
  console.error('Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET in .env first (Google Cloud > Credentials > OAuth client ID > Desktop app).');
  process.exit(1);
}

const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: clientId,
  redirect_uri: REDIRECT,
  response_type: 'code',
  scope: SCOPE,
  access_type: 'offline',
  prompt: 'consent',
  login_hint: process.env.EMAIL_USER || '',
});

function saveToEnv(token) {
  const envPath = path.join(__dirname, '..', '.env');
  let text = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
  if (/^GMAIL_REFRESH_TOKEN=.*$/m.test(text)) text = text.replace(/^GMAIL_REFRESH_TOKEN=.*$/m, `GMAIL_REFRESH_TOKEN=${token}`);
  else text += `${text.endsWith('\n') || !text ? '' : '\n'}GMAIL_REFRESH_TOKEN=${token}\n`;
  fs.writeFileSync(envPath, text);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT);
  if (url.pathname !== '/oauth2callback') { res.writeHead(404); return res.end(); }
  const code = url.searchParams.get('code');
  if (!code) {
    res.end(`Google did not allow access: ${url.searchParams.get('error') || 'unknown'}. You can close this tab.`);
    console.error('No code received:', url.searchParams.get('error'));
    server.close();
    return;
  }
  try {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: REDIRECT, grant_type: 'authorization_code' }),
    });
    const data = await r.json();
    if (!data.refresh_token) throw new Error(data.error_description || data.error || 'No refresh token returned');
    saveToEnv(data.refresh_token);
    res.end('Done! The Gmail token was saved to your .env. You can close this tab and go back to the terminal.');
    console.log('\nSaved GMAIL_REFRESH_TOKEN to .env.');
    console.log('For Render, add this environment variable (keep it secret):');
    console.log(`GMAIL_REFRESH_TOKEN=${data.refresh_token}\n`);
  } catch (err) {
    res.end('Something went wrong: ' + err.message);
    console.error('Token exchange failed:', err.message);
  }
  server.close();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('Open this link in your browser, sign in with', process.env.EMAIL_USER || 'your Gmail', 'and click Allow:\n');
  console.log(authUrl + '\n');
  console.log('Waiting for Google to send you back here...');
});
