/**
 * Module C: Bring Your Own AI Key (BYOK) & Fallback Service
 * Supports Gemini, OpenRouter, Groq, OpenAI, and Claude.
 * Keys are encrypted with AES-256-GCM and never returned in plaintext.
 */

const crypto = require('crypto');

// Encryption algorithm used to securely store API keys in MySQL
const ALGORITHM = 'aes-256-gcm';

const PROVIDERS = ['gemini', 'openrouter', 'groq', 'openai', 'claude'];

// OpenAI-compatible chat endpoints.
const OPENAI_COMPATIBLE_URLS = {
  openai: 'https://api.openai.com/v1/chat/completions',
  openrouter: 'https://openrouter.ai/api/v1/chat/completions',
  groq: 'https://api.groq.com/openai/v1/chat/completions',
};

// Derives a 32-byte encryption key from APP_SECRET in .env
function getEncryptionKey() {
  const secret = process.env.APP_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('APP_SECRET environment variable (min 16 chars) is required for key encryption');
  }
  return crypto.createHash('sha256').update(secret).digest();
}

// Encrypts a plain API key before saving it to the database
function encryptKey(plainKey) {
  const iv = crypto.randomBytes(12); // Random initialization vector for each key
  const cipher = crypto.createCipheriv(ALGORITHM, getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainKey, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag(); // Auth tag ensures the encrypted data wasn't tampered with
  return `${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

// Decrypts the stored key only in memory when making an AI API call
function decryptKey(encryptedPayload) {
  const [ivHex, tagHex, dataHex] = encryptedPayload.split(':');
  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    getEncryptionKey(),
    Buffer.from(ivHex, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

// Masks a key for safe display in the Admin UI (e.g., "AIza...9xQp")
function maskKey(plainKey) {
  if (!plainKey || plainKey.length < 8) return '****';
  return `${plainKey.slice(0, 4)}...${plainKey.slice(-4)}`;
}

// A provider that does not answer within this time counts as failed, so the next key is tried.
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 30000);

// Network blips, rate limits and "high demand" answers are worth one quick retry on the same key.
function isTransientError(err) {
  return /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|timeout|aborted| 429| 500| 502| 503| 504|high demand|overloaded/i.test(String(err && err.message));
}

async function invokeProvider(provider, modelName, apiKey, messages, systemPrompt) {
  const start = Date.now();

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
      // Key goes in a header, not the URL, so it never shows up in logs or error messages.
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        system_instruction: systemPrompt ? { parts: [{ text: systemPrompt }] } : undefined,
        contents: messages.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: m.content }],
        })),
      }),
    });
    if (!res.ok) throw new Error(`Gemini error ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const tokens = data.usageMetadata?.totalTokenCount || 0;
    return { text, tokens, costUsd: tokens * 0.0000005, latencyMs: Date.now() - start };
  }

  if (OPENAI_COMPATIBLE_URLS[provider]) {
    const url = OPENAI_COMPATIBLE_URLS[provider];
    const res = await fetch(url, {
      method: 'POST',
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelName,
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          ...messages,
        ],
      }),
    });
    if (!res.ok) throw new Error(`${provider} error ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || '';
    const tokens = data.usage?.total_tokens || 0;
    return { text, tokens, costUsd: tokens * 0.000002, latencyMs: Date.now() - start };
  }

  if (provider === 'claude') {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: AbortSignal.timeout(AI_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelName,
        max_tokens: 1024,
        system: systemPrompt || undefined,
        messages,
      }),
    });
    if (!res.ok) throw new Error(`Claude error ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const text = data.content?.[0]?.text || '';
    const tokens = (data.usage?.input_tokens || 0) + (data.usage?.output_tokens || 0);
    return { text, tokens, costUsd: tokens * 0.000003, latencyMs: Date.now() - start };
  }

  throw new Error(`Unsupported provider: ${provider}`);
}

// Sends a test prompt to verify if an API key works ("Test key" button) and logs the call
async function testKey(provider, modelName, plainKey, db = null) {
  const start = Date.now();
  try {
    const result = await invokeProvider(
      provider,
      modelName,
      plainKey,
      [{ role: 'user', content: 'Reply with OK' }],
      'You are a health check.'
    );
    if (db) {
      await db.execute(
        `INSERT INTO ai_call_logs (ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status)
         VALUES (NULL, ?, ?, ?, ?, ?, 'success')`,
        [provider, modelName, result.tokens, result.costUsd, result.latencyMs]
      );
    }
    return { valid: true, estimatedCostUsd: result.costUsd, latencyMs: result.latencyMs };
  } catch (err) {
    if (db) {
      await db.execute(
        `INSERT INTO ai_call_logs (ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status)
         VALUES (NULL, ?, ?, 0, 0, ?, 'failed')`,
        [provider, modelName, Date.now() - start]
      );
    }
    return { valid: false, error: err.message };
  }
}

// Tries active AI keys in priority_order; if the main one fails (or cannot be decrypted), falls back to the next key
// Logs every attempt (success, fallback_triggered, or failed) into ai_call_logs
async function callAIWithFallback(db, { ticketId = null, messages, systemPrompt = '' }) {
  const [keys] = await db.execute(
    `SELECT key_id, provider, model_name, encrypted_key
     FROM ai_keys
     WHERE is_active = TRUE
     ORDER BY priority_order ASC, key_id ASC`
  );

  if (keys.length === 0) {
    throw new Error('No active AI keys configured');
  }

  let lastError = null;
  for (let i = 0; i < keys.length; i++) {
    const row = keys[i];
    const attemptStart = Date.now();
    try {
      const apiKey = decryptKey(row.encrypted_key);
      let result;
      try {
        result = await invokeProvider(row.provider, row.model_name, apiKey, messages, systemPrompt);
      } catch (firstErr) {
        if (!isTransientError(firstErr)) throw firstErr;
        await new Promise((r) => setTimeout(r, 1500));
        result = await invokeProvider(row.provider, row.model_name, apiKey, messages, systemPrompt);
      }
      const status = i === 0 ? 'success' : 'fallback_triggered';
      await db.execute(
        `INSERT INTO ai_call_logs (ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [ticketId, row.provider, row.model_name, result.tokens, result.costUsd, result.latencyMs, status]
      );
      return { ...result, provider: row.provider, model_name: row.model_name, estimatedCostUsd: result.costUsd };
    } catch (err) {
      lastError = err;
      await db.execute(
        `INSERT INTO ai_call_logs (ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status)
         VALUES (?, ?, ?, 0, 0, ?, 'failed')`,
        [ticketId, row.provider, row.model_name, Date.now() - attemptStart]
      );
    }
  }

  throw new Error(`All AI keys failed. Last error: ${lastError?.message}`);
}

async function listKeys(db) {
  const [rows] = await db.execute(
    `SELECT key_id, provider, model_name, priority_order, is_active, last_tested_status, created_at
     FROM ai_keys ORDER BY priority_order ASC, key_id ASC`
  );
  return rows;
}

async function addKey(db, { provider, modelName, apiKey, priorityOrder = null }) {
  const encrypted = encryptKey(apiKey);
  let order = priorityOrder;
  if (order === null || order === undefined || order === '') {
    const [[row]] = await db.execute('SELECT COALESCE(MAX(priority_order), 0) + 1 AS next FROM ai_keys');
    order = row.next;
  }
  const [result] = await db.execute(
    `INSERT INTO ai_keys (provider, model_name, encrypted_key, priority_order, is_active)
     VALUES (?, ?, ?, ?, TRUE)`,
    [provider, modelName, encrypted, Number(order)]
  );
  await normalizePriorities(db);
  return result.insertId;
}

// Renumbers keys 1..n keeping their current order, so "main" is always priority 1.
async function normalizePriorities(db) {
  const keys = await listKeys(db);
  for (let i = 0; i < keys.length; i++) {
    if (Number(keys[i].priority_order) !== i + 1) {
      await db.execute('UPDATE ai_keys SET priority_order = ? WHERE key_id = ?', [i + 1, keys[i].key_id]);
    }
  }
}

// Admin picks which provider/model the AI uses: that key becomes priority 1, the rest keep their order.
async function makeMainKey(db, keyId) {
  const keys = await listKeys(db);
  const target = keys.find((k) => Number(k.key_id) === Number(keyId));
  if (!target) throw Object.assign(new Error('Key not found'), { statusCode: 404 });
  const ordered = [target, ...keys.filter((k) => k !== target)];
  for (let i = 0; i < ordered.length; i++) {
    await db.execute('UPDATE ai_keys SET priority_order = ? WHERE key_id = ?', [i + 1, ordered[i].key_id]);
  }
  await db.execute('UPDATE ai_keys SET is_active = TRUE WHERE key_id = ?', [keyId]);
}

async function moveKey(db, keyId, direction) {
  const keys = await listKeys(db);
  const idx = keys.findIndex((k) => Number(k.key_id) === Number(keyId));
  if (idx === -1) throw Object.assign(new Error('Key not found'), { statusCode: 404 });
  const swap = direction === 'up' ? idx - 1 : idx + 1;
  if (swap < 0 || swap >= keys.length) return;
  [keys[idx], keys[swap]] = [keys[swap], keys[idx]];
  for (let i = 0; i < keys.length; i++) {
    await db.execute('UPDATE ai_keys SET priority_order = ? WHERE key_id = ?', [i + 1, keys[i].key_id]);
  }
}

async function setKeyActive(db, keyId, isActive) {
  await db.execute('UPDATE ai_keys SET is_active = ? WHERE key_id = ?', [Boolean(isActive), keyId]);
}

async function updateKeyModel(db, keyId, modelName) {
  await db.execute('UPDATE ai_keys SET model_name = ?, last_tested_status = \'untested\' WHERE key_id = ?', [modelName, keyId]);
}

async function deleteKey(db, keyId) {
  await db.execute('DELETE FROM ai_keys WHERE key_id = ?', [keyId]);
  await normalizePriorities(db);
}

// "Test key" for a key that is already saved: decrypts in memory, tests, stores valid/invalid.
async function testSavedKey(db, keyId) {
  const [rows] = await db.execute('SELECT key_id, provider, model_name, encrypted_key FROM ai_keys WHERE key_id = ?', [keyId]);
  if (rows.length === 0) throw Object.assign(new Error('Key not found'), { statusCode: 404 });
  const row = rows[0];
  let result;
  try {
    result = await testKey(row.provider, row.model_name, decryptKey(row.encrypted_key), db);
  } catch (err) {
    result = { valid: false, error: err.message };
  }
  await db.execute('UPDATE ai_keys SET last_tested_status = ? WHERE key_id = ?', [result.valid ? 'valid' : 'invalid', keyId]);
  return result;
}

module.exports = {
  isTransientError,
  PROVIDERS,
  listKeys,
  addKey,
  makeMainKey,
  moveKey,
  setKeyActive,
  updateKeyModel,
  deleteKey,
  testSavedKey,
  encryptKey,
  decryptKey,
  maskKey,
  testKey,
  callAIWithFallback,
};
