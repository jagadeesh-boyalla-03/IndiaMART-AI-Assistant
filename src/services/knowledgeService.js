/**
 * Module A: Knowledge Brain Service
 * Learns from supplier pages, sitemaps, website pages, custom text, and documents.
 * Supports include/exclude (single pages and whole sources), Sync Again, and source/date citations.
 * Vector search: on TiDB the `embedding` column is VECTOR(64) and similarity is computed in SQL with
 * VEC_COSINE_DISTANCE; on plain MySQL it is a JSON column and cosine similarity is computed in Node.
 */

const crypto = require('crypto');
const { PDFParse } = require('pdf-parse');
const mammoth = require('mammoth');

// Lightweight deterministic 64-dim hashing embedding stored as JSON in MySQL
function computeEmbedding(text, dims = 64) {
  const vec = new Array(dims).fill(0);
  const words = (text || '').toLowerCase().split(/\W+/).filter((w) => w.length > 2);
  for (const w of words) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) {
      h ^= w.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    vec[Math.abs(h) % dims] += 1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}

function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

async function extractDocumentText(buffer, filename) {
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.pdf')) {
    const parser = new PDFParse({ data: buffer });
    try {
      const result = await parser.getText();
      return result.text || '';
    } finally {
      await parser.destroy();
    }
  }
  if (lower.endsWith('.docx')) {
    const res = await mammoth.extractRawText({ buffer });
    return res.value || '';
  }
  if (lower.endsWith('.txt') || lower.endsWith('.md') || lower.endsWith('.html') || lower.endsWith('.htm')) {
    const text = buffer.toString('utf8');
    return lower.endsWith('.html') || lower.endsWith('.htm') ? stripHtml(text) : text;
  }
  const err = new Error('Unsupported file type. Upload a PDF, Word (.docx), .txt or .md file.');
  err.statusCode = 400;
  throw err;
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function chunkText(text, maxLen = 800) {
  const chunks = [];
  for (let i = 0; i < text.length; i += maxLen) {
    chunks.push(text.slice(i, i + maxLen));
  }
  return chunks;
}

async function insertChunks(db, sourceId, text, label) {
  let count = 0;
  for (const chunk of chunkText(text)) {
    if (!chunk.trim()) continue;
    const emb = JSON.stringify(computeEmbedding(chunk));
    await db.execute(
      `INSERT INTO knowledge_chunks (source_id, content, embedding, source_label) VALUES (?, ?, ?, ?)`,
      [sourceId, chunk, emb, label]
    );
    count += 1;
  }
  return count;
}

async function addKnowledgeSource(db, { sourceType, title, sourceUrl = null, rawText = '' }) {
  const [res] = await db.execute(
    `INSERT INTO knowledge_sources (source_type, title, source_url, is_included, last_synced_at)
     VALUES (?, ?, ?, TRUE, NOW())`,
    [sourceType, title, sourceUrl]
  );
  const sourceId = res.insertId;
  if (rawText) await insertChunks(db, sourceId, rawText, title);
  return sourceId;
}

/** Adds a sitemap or single web page and learns it right away. */
async function addWebSource(db, { sourceType, title, sourceUrl }) {
  const [res] = await db.execute(
    `INSERT INTO knowledge_sources (source_type, title, source_url, is_included, last_synced_at)
     VALUES (?, ?, ?, TRUE, NULL)`,
    [sourceType, title, sourceUrl]
  );
  const sourceId = res.insertId;
  let syncError = null;
  try {
    await syncWebSource(db, sourceId, sourceUrl);
  } catch (err) {
    syncError = err.message;
  }
  return { sourceId, syncError };
}

function pageHash(pageUrl) {
  return crypto.createHash('sha256').update(String(pageUrl)).digest('hex');
}

async function excludePageUrl(db, pageUrl, sourceId = null) {
  await db.execute(`INSERT IGNORE INTO excluded_pages (source_id, page_url, page_hash) VALUES (?, ?, ?)`, [sourceId, pageUrl, pageHash(pageUrl)]);
  await db.execute(`DELETE FROM knowledge_chunks WHERE source_label = ?`, [pageUrl]);
}

/** Re-includes a page and learns it again immediately. */
async function includePageUrl(db, pageUrl) {
  const [rows] = await db.execute(`SELECT source_id FROM excluded_pages WHERE page_hash = ?`, [pageHash(pageUrl)]);
  await db.execute(`DELETE FROM excluded_pages WHERE page_hash = ?`, [pageHash(pageUrl)]);
  const sourceId = rows.length ? rows[0].source_id : null;
  if (sourceId) {
    try {
      await syncSinglePage(db, sourceId, pageUrl);
    } catch {
      // It will be picked up on the next Sync Again.
    }
  }
}

async function toggleSourceInclusion(db, sourceId, isIncluded) {
  await db.execute(`UPDATE knowledge_sources SET is_included = ? WHERE source_id = ?`, [Boolean(isIncluded), sourceId]);
}

async function removeKnowledgeSource(db, sourceId) {
  await db.execute(`DELETE FROM knowledge_sources WHERE source_id = ?`, [sourceId]);
}

async function listSources(db) {
  const [rows] = await db.execute(
    `SELECT ks.source_id, ks.source_type, ks.title, ks.source_url, ks.is_included, ks.last_synced_at, ks.created_at,
            COUNT(kc.chunk_id) AS chunk_count, MAX(kc.updated_at) AS content_updated_at
     FROM knowledge_sources ks
     LEFT JOIN knowledge_chunks kc ON kc.source_id = ks.source_id
     GROUP BY ks.source_id, ks.source_type, ks.title, ks.source_url, ks.is_included, ks.last_synced_at, ks.created_at
     ORDER BY ks.source_type, ks.source_id DESC`
  );
  return rows;
}

/** Pages learned from a sitemap/web source, plus the excluded ones, each with its last-updated date. */
async function listSourcePages(db, sourceId) {
  const [learned] = await db.execute(
    `SELECT source_label AS page_url, COUNT(*) AS chunk_count, MAX(updated_at) AS updated_at
     FROM knowledge_chunks WHERE source_id = ? GROUP BY source_label ORDER BY source_label`,
    [sourceId]
  );
  const [excluded] = await db.execute(
    `SELECT page_url, created_at FROM excluded_pages WHERE source_id = ? ORDER BY page_url`,
    [sourceId]
  );
  return [
    ...learned.map((p) => ({ page_url: p.page_url, chunk_count: p.chunk_count, updated_at: p.updated_at, excluded: false })),
    ...excluded.map((p) => ({ page_url: p.page_url, chunk_count: 0, updated_at: p.created_at, excluded: true })),
  ];
}

/** Every piece of knowledge with its source and last-updated date. */
async function listChunks(db, { sourceId = null, limit = 200 } = {}) {
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const params = [];
  let where = '';
  if (sourceId) {
    where = 'WHERE kc.source_id = ?';
    params.push(Number(sourceId));
  }
  const [rows] = await db.execute(
    `SELECT kc.chunk_id, kc.source_id, ks.title AS source_title, ks.source_type, kc.source_label,
            LEFT(kc.content, 300) AS preview, kc.updated_at
     FROM knowledge_chunks kc JOIN knowledge_sources ks ON kc.source_id = ks.source_id
     ${where}
     ORDER BY kc.chunk_id DESC LIMIT ${lim}`,
    params
  );
  return rows;
}

async function syncSupplierPages(db) {
  const [suppliers] = await db.execute(
    `SELECT s.supplier_id, s.company, s.city, s.about, s.products, s.min_order_quantity,
            c.category_name, mp.plan_name
     FROM suppliers s
     JOIN categories c ON s.category_id = c.category_id
     JOIN membership_plans mp ON s.plan_id = mp.plan_id
     WHERE s.status = 'active'`
  );

  for (const s of suppliers) {
    const label = `Supplier Page: ${s.company}`;
    const text = `${s.company} (${s.plan_name}) in ${s.city}. Category: ${s.category_name}. Products: ${s.products}. Minimum order quantity (MOQ): ${s.min_order_quantity}. About: ${s.about}`;

    const [existing] = await db.execute(
      `SELECT source_id FROM knowledge_sources WHERE source_type = 'supplier_page' AND source_url = ?`,
      [`/suppliers/${s.supplier_id}`]
    );

    if (existing.length > 0) {
      const sourceId = existing[0].source_id;
      await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ?`, [sourceId]);
      await insertChunks(db, sourceId, text, label);
      await db.execute(`UPDATE knowledge_sources SET title = ?, last_synced_at = NOW() WHERE source_id = ?`, [label, sourceId]);
    } else {
      await addKnowledgeSource(db, {
        sourceType: 'supplier_page',
        title: label,
        sourceUrl: `/suppliers/${s.supplier_id}`,
        rawText: text,
      });
    }
  }
  // Suppliers that became inactive: drop their pages.
  await db.execute(
    `DELETE ks FROM knowledge_sources ks
     WHERE ks.source_type = 'supplier_page' AND ks.source_url NOT IN (
       SELECT CONCAT('/suppliers/', s.supplier_id) FROM suppliers s WHERE s.status = 'active')`
  );
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  return res.text();
}

async function syncSinglePage(db, sourceId, pageUrl) {
  const text = stripHtml(await fetchText(pageUrl));
  await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ? AND source_label = ?`, [sourceId, pageUrl]);
  await insertChunks(db, sourceId, text, pageUrl);
}

// Supplier pages are learned straight from the suppliers table, so sitemap entries for them are skipped.
function isSupplierPageUrl(url) {
  try {
    return /^\/suppliers\/\d+\/?$/.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

async function syncWebSource(db, sourceId, url) {
  const body = await fetchText(url);
  const errors = [];

  if (url.endsWith('.xml') || /<urlset[\s>]/i.test(body)) {
    const [excludedRows] = await db.execute(`SELECT page_url FROM excluded_pages`);
    const excludedSet = new Set(excludedRows.map((r) => r.page_url));
    const locs = [...body.matchAll(/<loc>\s*(.*?)\s*<\/loc>/g)].map((m) => m[1]);
    await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ?`, [sourceId]);
    for (const pageUrl of locs) {
      if (excludedSet.has(pageUrl) || isSupplierPageUrl(pageUrl)) continue;
      try {
        const text = stripHtml(await fetchText(pageUrl));
        await insertChunks(db, sourceId, text, pageUrl);
      } catch (err) {
        errors.push(err.message);
      }
    }
  } else {
    await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ?`, [sourceId]);
    await insertChunks(db, sourceId, stripHtml(body), url);
  }

  await db.execute(`UPDATE knowledge_sources SET last_synced_at = NOW() WHERE source_id = ?`, [sourceId]);
  return { errors };
}

async function syncAllSources(db) {
  const errors = [];
  await syncSupplierPages(db);
  const [webSources] = await db.execute(
    `SELECT source_id, source_url FROM knowledge_sources
     WHERE source_type IN ('sitemap', 'webpage') AND is_included = TRUE AND source_url IS NOT NULL`
  );
  for (const src of webSources) {
    try {
      const r = await syncWebSource(db, src.source_id, src.source_url);
      errors.push(...r.errors);
    } catch (err) {
      errors.push(err.message);
    }
  }
  return { errors };
}

let vectorModeCache = null;
async function isVectorMode(db) {
  if (vectorModeCache !== null) return vectorModeCache;
  try {
    const [rows] = await db.execute(
      `SELECT DATA_TYPE AS t FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'knowledge_chunks' AND COLUMN_NAME = 'embedding'`
    );
    vectorModeCache = Boolean(rows && rows[0] && String(rows[0].t).toLowerCase().startsWith('vector'));
  } catch {
    vectorModeCache = false;
  }
  return vectorModeCache;
}

async function searchKnowledge(db, query, limit = 5) {
  const queryVec = computeEmbedding(query);
  const terms = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 2);

  let rows;
  const vector = await isVectorMode(db);
  if (vector) {
    [rows] = await db.execute(
      `SELECT kc.content, kc.source_label, kc.updated_at,
              (1 - VEC_COSINE_DISTANCE(kc.embedding, ?)) AS vec_score
       FROM knowledge_chunks kc
       JOIN knowledge_sources ks ON kc.source_id = ks.source_id
       WHERE ks.is_included = TRUE`,
      [JSON.stringify(queryVec)]
    );
  } else {
    [rows] = await db.execute(
      `SELECT kc.content, kc.embedding, kc.source_label, kc.updated_at
       FROM knowledge_chunks kc
       JOIN knowledge_sources ks ON kc.source_id = ks.source_id
       WHERE ks.is_included = TRUE`
    );
  }

  const scored = (rows || []).map((row) => {
    const lower = String(row.content).toLowerCase();
    const keywordScore = terms.reduce((acc, term) => acc + (lower.includes(term) ? 1 : 0), 0);
    let vecScore = 0;
    if (vector) {
      vecScore = Number(row.vec_score) || 0;
    } else {
      let vec = row.embedding;
      if (typeof vec === 'string') {
        try { vec = JSON.parse(vec); } catch { vec = null; }
      }
      vecScore = vec ? cosineSimilarity(queryVec, vec) : 0;
    }
    return {
      content: row.content,
      source_label: row.source_label,
      updated_at: row.updated_at,
      score: vecScore + keywordScore * 0.25,
    };
  });

  return scored
    .filter((r) => r.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

module.exports = {
  computeEmbedding,
  cosineSimilarity,
  extractDocumentText,
  stripHtml,
  addKnowledgeSource,
  addWebSource,
  toggleSourceInclusion,
  excludePageUrl,
  includePageUrl,
  removeKnowledgeSource,
  listSources,
  listSourcePages,
  listChunks,
  syncSupplierPages,
  syncWebSource,
  syncAllSources,
  searchKnowledge,
};
