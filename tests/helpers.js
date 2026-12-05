/**
 * Test helpers: a recording fake database and a scripted fake AI.
 */
const ai = require('../src/services/aiProviderService');

/**
 * Fake DB that records every SQL statement. `handlers` is a list of [regex, fn(params, sql)]
 * checked in order; otherwise SELECT -> no rows, INSERT -> new insertId, UPDATE/DELETE -> 1 row.
 */
function recordingDb(handlers = []) {
  let nextId = 1000;
  const calls = [];
  return {
    calls,
    sqlLog: () => calls.map((c) => c.sql.replace(/\s+/g, ' ').trim()),
    async execute(sql, params = []) {
      calls.push({ sql, params });
      for (const [re, fn] of handlers) {
        if (re.test(sql)) return fn(params, sql);
      }
      const s = sql.trim().toUpperCase();
      if (s.startsWith('SELECT')) return [[]];
      if (s.startsWith('INSERT')) return [{ insertId: nextId++, affectedRows: 1 }];
      return [{ affectedRows: 1 }];
    },
  };
}

/** Replaces callAIWithFallback with a scripted function. Returns { restore, prompts }. */
function fakeAI(responder) {
  const original = ai.callAIWithFallback;
  const prompts = [];
  ai.callAIWithFallback = async (db, args) => {
    prompts.push(args);
    const text = typeof responder === 'function' ? await responder(args) : String(responder);
    return { text, tokens: 10, costUsd: 0.00001, latencyMs: 5, provider: 'fake', model_name: 'fake-model', estimatedCostUsd: 0.00001 };
  };
  return { prompts, restore: () => { ai.callAIWithFallback = original; } };
}

module.exports = { recordingDb, fakeAI };
