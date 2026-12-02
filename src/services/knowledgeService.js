/**
 * Module A: Knowledge Brain Service
 * Learns from supplier pages, sitemaps, website pages, custom text, and documents.
 * Supports include/exclude, Sync Again, and source/date citations.
 */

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

async function addKnowledgeSource(db, { sourceType, title, sourceUrl = null, rawText = '' }) {
  const [res] = await db.execute(
    `INSERT INTO knowledge_sources (source_type, title, source_url, is_included, last_synced_at)
     VALUES (?, ?, ?, TRUE, NOW())`,
    [sourceType, title, sourceUrl]
  );
  const sourceId = res.insertId;

  if (rawText) {
    const chunks = chunkText(rawText);
    for (const chunk of chunks) {
      await db.execute(
        `INSERT INTO knowledge_chunks (source_id, content, source_label)
         VALUES (?, ?, ?)`,
        [sourceId, chunk, title]
      );
    }
  }

  return sourceId;
}

async function toggleSourceInclusion(db, sourceId, isIncluded) {
  await db.execute(
    `UPDATE knowledge_sources SET is_included = ? WHERE source_id = ?`,
    [Boolean(isIncluded), sourceId]
  );
}

async function removeKnowledgeSource(db, sourceId) {
  await db.execute(`DELETE FROM knowledge_sources WHERE source_id = ?`, [sourceId]);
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
    const text = `${s.company} (${s.plan_name}) in ${s.city}. Category: ${s.category_name}. Products: ${s.products}. MOQ: ${s.min_order_quantity}. About: ${s.about}`;

    const [existing] = await db.execute(
      `SELECT source_id FROM knowledge_sources WHERE source_type = 'supplier_page' AND title = ?`,
      [label]
    );

    if (existing.length > 0) {
      const sourceId = existing[0].source_id;
      await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ?`, [sourceId]);
      await db.execute(
        `INSERT INTO knowledge_chunks (source_id, content, source_label) VALUES (?, ?, ?)`,
        [sourceId, text, label]
      );
      await db.execute(`UPDATE knowledge_sources SET last_synced_at = NOW() WHERE source_id = ?`, [sourceId]);
    } else {
      await addKnowledgeSource(db, {
        sourceType: 'supplier_page',
        title: label,
        sourceUrl: `/suppliers/${s.supplier_id}`,
        rawText: text,
      });
    }
  }
}

async function syncWebSource(db, sourceId, url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const body = await res.text();

  if (url.endsWith('.xml')) {
    const locs = [...body.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
    await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ?`, [sourceId]);
    for (const pageUrl of locs) {
      const pageRes = await fetch(pageUrl);
      if (pageRes.ok) {
        const text = stripHtml(await pageRes.text());
        for (const chunk of chunkText(text)) {
          await db.execute(
            `INSERT INTO knowledge_chunks (source_id, content, source_label) VALUES (?, ?, ?)`,
            [sourceId, chunk, pageUrl]
          );
        }
      }
    }
  } else {
    const text = stripHtml(body);
    await db.execute(`DELETE FROM knowledge_chunks WHERE source_id = ?`, [sourceId]);
    for (const chunk of chunkText(text)) {
      await db.execute(
        `INSERT INTO knowledge_chunks (source_id, content, source_label) VALUES (?, ?, ?)`,
        [sourceId, chunk, url]
      );
    }
  }

  await db.execute(`UPDATE knowledge_sources SET last_synced_at = NOW() WHERE source_id = ?`, [sourceId]);
}

async function syncAllSources(db) {
  await syncSupplierPages(db);
  const [webSources] = await db.execute(
    `SELECT source_id, source_url FROM knowledge_sources
     WHERE source_type IN ('sitemap', 'webpage') AND is_included = TRUE AND source_url IS NOT NULL`
  );
  for (const src of webSources) {
    await syncWebSource(db, src.source_id, src.source_url);
  }
}

async function searchKnowledge(db, query, limit = 5) {
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length > 2);

  const [rows] = await db.execute(
    `SELECT kc.content, kc.source_label, kc.updated_at
     FROM knowledge_chunks kc
     JOIN knowledge_sources ks ON kc.source_id = ks.source_id
     WHERE ks.is_included = TRUE`
  );

  const scored = rows.map((row) => {
    const lower = row.content.toLowerCase();
    const score = terms.reduce((acc, term) => acc + (lower.includes(term) ? 1 : 0), 0);
    return { ...row, score };
  });

  return scored
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

module.exports = {
  addKnowledgeSource,
  toggleSourceInclusion,
  removeKnowledgeSource,
  syncSupplierPages,
  syncWebSource,
  syncAllSources,
  searchKnowledge,
};
