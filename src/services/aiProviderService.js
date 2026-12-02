/**
 * Module C: Bring Your Own AI Key (BYOK) & Fallback Service
 * Supports Gemini, OpenRouter, OpenAI, and Claude.
 * Keys are encrypted with AES-256-GCM and never returned in plaintext.
 */

const crypto = require('crypto');

// Encryption algorithm used to securely store API keys in MySQL
const ALGORITHM = 'aes-256-gcm';

// Derives a 32-byte encryption key from APP_SECRET in .env
function getEncryptionKey() {
  const secret = process.env.APP_SECRET || 'default_32_byte_dev_secret_key!!';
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

async function invokeProvider(provider, modelName, apiKey, messages, systemPrompt) {
  const start = Date.now();

  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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

  if (provider === 'openai' || provider === 'openrouter') {
    const url =
      provider === 'openrouter'
        ? 'https://openrouter.ai/api/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions';
    const res = await fetch(url, {
      method: 'POST',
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

// Sends a test prompt to verify if an API key works ("Test key" button)
async function testKey(provider, modelName, plainKey) {
  try {
    await invokeProvider(
      provider,
      modelName,
      plainKey,
      [{ role: 'user', content: 'Reply with OK' }],
      'You are a health check.'
    );
    return { valid: true };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

// Tries active AI keys in priority_order; if the main one fails, falls back to the next key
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
    const apiKey = decryptKey(row.encrypted_key);
    try {
      const result = await invokeProvider(
        row.provider,
        row.model_name,
        apiKey,
        messages,
        systemPrompt
      );
      const status = i === 0 ? 'success' : 'fallback_triggered';
      await db.execute(
        `INSERT INTO ai_call_logs (ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [ticketId, row.provider, row.model_name, result.tokens, result.costUsd, result.latencyMs, status]
      );
      return { ...result, provider: row.provider, model_name: row.model_name };
    } catch (err) {
      lastError = err;
      await db.execute(
        `INSERT INTO ai_call_logs (ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status)
         VALUES (?, ?, ?, 0, 0, 0, 'failed')`,
        [ticketId, row.provider, row.model_name]
      );
    }
  }

  throw new Error(`All AI keys failed. Last error: ${lastError?.message}`);
}

module.exports = {
  encryptKey,
  decryptKey,
  maskKey,
  testKey,
  callAIWithFallback,
};
