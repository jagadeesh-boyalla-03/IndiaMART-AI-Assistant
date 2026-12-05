require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const { rateLimit } = require('express-rate-limit');
const db = require('./db');
const { loginUser, requireAuth } = require('./middleware/auth');
const v = require('./middleware/validate');
const matching = require('./services/matchingService');
const buyer = require('./services/buyerChatService');
const supplierChat = require('./services/supplierChatService');
const emailSvc = require('./services/emailService');
const inbox = require('./services/inboxService');
const admin = require('./services/adminService');
const knowledge = require('./services/knowledgeService');
const rulesSkills = require('./services/rulesSkillsService');
const aiKeys = require('./services/aiProviderService');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

app.set('trust proxy', 1);
const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors(corsOrigins.length ? { origin: corsOrigins } : { origin: false }));
app.use(express.json({ limit: '1mb' }));

const limiter = (windowMinutes, max) =>
  rateLimit({ windowMs: windowMinutes * 60 * 1000, limit: max, standardHeaders: 'draft-7', legacyHeaders: false, message: { success: false, error: 'Too many requests, please slow down.' } });
const loginLimiter = limiter(15, 20);
const chatLimiter = limiter(1, 20);

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function baseUrl(req) {
  const env = process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL;
  return (env || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

// Wraps async handlers: errors become JSON with the right status code.
const h = (fn) => async (req, res) => {
  try {
    const result = await fn(req, res);
    if (!res.headersSent) res.json({ success: true, ...(result || {}) });
  } catch (err) {
    const status = err.statusCode || 500;
    if (status >= 500) console.error(`${req.method} ${req.path}:`, err.message);
    res.status(status).json({ success: false, error: err.message });
  }
};

const id = (req, name = 'id') => v.requireId(req.params[name], name);

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// ---------------------------------------------------------------------------
// Sample IndiaMART website (Knowledge Brain learns from these pages)
// ---------------------------------------------------------------------------
const STATIC_PAGES = [
  'support.html',
  'support-payments.html',
  'how-to-sell.html',
  'how-to-add-product.html',
  'how-to-respond-to-requirements.html',
  'blog-b2b-sourcing.html',
  'blog-choosing-suppliers.html',
  'docs-buyer-guide.html',
];

app.get('/sitemap.xml', async (req, res) => {
  try {
    const base = baseUrl(req);
    const [suppliers] = await db.execute(`SELECT supplier_id, signup_date FROM suppliers WHERE status = 'active' ORDER BY supplier_id`);
    const today = new Date().toISOString().split('T')[0];
    const urls = [
      ...STATIC_PAGES.map((p) => `  <url><loc>${base}/${p}</loc><lastmod>${today}</lastmod></url>`),
      `  <url><loc>${base}/suppliers</loc><lastmod>${today}</lastmod></url>`,
      ...suppliers.map((s) => `  <url><loc>${base}/suppliers/${s.supplier_id}</loc><lastmod>${today}</lastmod></url>`),
    ];
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
  } catch (err) {
    res.status(500).type('text/plain').send('Sitemap unavailable');
  }
});

const SITE_NAV = '<a href="/suppliers">All suppliers</a> <a href="/support.html">Support</a> <a href="/how-to-sell.html">How to sell</a> <a href="/blog-b2b-sourcing.html">Blog</a> <a href="/docs-buyer-guide.html">Buyer guide</a> <a class="cta" href="/">AI Assistant</a>';
const SITE_FOOTER = '<footer class="site-footer"><div class="inner"><div><a href="/support.html">Support</a><a href="/support-payments.html">Payments</a><a href="/how-to-add-product.html">Add a product</a><a href="/sitemap.xml">Sitemap</a></div><div>Sample website for the IndiaMART AI Assistant project</div></div></footer>';

function pageShell(title, body, { script = '' } = {}) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/site.css"></head>
<body><header class="site-header"><div class="inner"><a class="brand" href="/suppliers">India<span>MART</span></a><nav class="site-nav">${SITE_NAV}</nav></div></header>
<main>${body}</main>${SITE_FOOTER}${script}</body></html>`;
}

function planClass(planName) {
  const name = String(planName || '').toLowerCase();
  if (name.includes('leading')) return 'plan-leading';
  if (name.includes('star')) return 'plan-star';
  return 'plan-basic';
}

// Filters the directory cards in the browser; the server still sends every active supplier.
const DIRECTORY_SCRIPT = `<script>
(function () {
  var q = document.getElementById('f-q'), cat = document.getElementById('f-cat'), city = document.getElementById('f-city');
  var cards = Array.prototype.slice.call(document.querySelectorAll('.card'));
  var count = document.getElementById('f-count'), empty = document.getElementById('f-empty');
  function apply() {
    var text = q.value.trim().toLowerCase(), shown = 0;
    cards.forEach(function (c) {
      var ok = (!text || c.dataset.search.indexOf(text) !== -1) && (!cat.value || c.dataset.category === cat.value) && (!city.value || c.dataset.city === city.value);
      c.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    count.textContent = shown + ' of ' + cards.length + ' suppliers';
    empty.style.display = shown ? 'none' : 'block';
  }
  [q, cat, city].forEach(function (el) { el.addEventListener('input', apply); el.addEventListener('change', apply); });
  apply();
})();
</script>`;

app.get('/suppliers', async (req, res) => {
  try {
    const [rows] = await db.execute(
      `SELECT s.supplier_id, s.company, s.city, s.products, s.min_order_quantity, c.category_name, mp.plan_name
       FROM suppliers s JOIN categories c ON s.category_id = c.category_id JOIN membership_plans mp ON s.plan_id = mp.plan_id
       WHERE s.status = 'active' ORDER BY c.category_name, mp.priority, s.company`
    );
    const uniq = (key) => [...new Set(rows.map((r) => r[key]))].sort();
    const options = (values) => values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join('');
    const cards = rows
      .map((s) => {
        const search = `${s.company} ${s.city} ${s.category_name} ${s.products || ''}`.toLowerCase();
        return `<div class="card" data-search="${escapeHtml(search)}" data-category="${escapeHtml(s.category_name)}" data-city="${escapeHtml(s.city)}">
  <span class="badge ${planClass(s.plan_name)}">${escapeHtml(s.plan_name)}</span>
  <h3><a href="/suppliers/${s.supplier_id}">${escapeHtml(s.company)}</a></h3>
  <div class="meta">${escapeHtml(s.city)} · ${escapeHtml(s.category_name)}</div>
  <div class="moq"><strong>MOQ:</strong> ${escapeHtml(s.min_order_quantity)}</div>
  <a class="view" href="/suppliers/${s.supplier_id}">View supplier →</a>
</div>`;
      })
      .join('');
    res.send(
      pageShell(
        'IndiaMART Supplier Directory',
        `<div class="dir-head"><h1>Supplier Directory</h1><p>Sample suppliers across 5 categories. To contact a supplier, post your requirement in the AI Assistant chat.</p></div>
<div class="filters">
  <input id="f-q" type="search" placeholder="Search company, product or city" aria-label="Search suppliers" />
  <select id="f-cat" aria-label="Category"><option value="">All categories</option>${options(uniq('category_name'))}</select>
  <select id="f-city" aria-label="City"><option value="">All cities</option>${options(uniq('city'))}</select>
</div>
<p class="count" id="f-count">${rows.length} suppliers</p>
<div class="cards">${cards}</div>
<div class="empty" id="f-empty">No suppliers match these filters.</div>`,
        { script: DIRECTORY_SCRIPT }
      )
    );
  } catch (err) {
    res.status(500).send('Server error');
  }
});

// Public supplier page (no phone, no email)
app.get('/suppliers/:id', async (req, res) => {
  try {
    const [rows] = await db.execute(
      `SELECT s.company, s.city, s.about, s.products, s.min_order_quantity, s.website,
              c.category_name, mp.plan_name
       FROM suppliers s
       JOIN categories c ON s.category_id = c.category_id
       JOIN membership_plans mp ON s.plan_id = mp.plan_id
       WHERE s.supplier_id = ? AND s.status = 'active'`,
      [Number(req.params.id) || 0]
    );
    if (rows.length === 0) return res.status(404).send(pageShell('Not found', '<article class="article"><h1>Supplier not found</h1><p><a href="/suppliers">Back to all suppliers</a></p></article>'));
    const s = rows[0];
    res.send(
      pageShell(
        `${s.company} | IndiaMART`,
        `<article class="article">
      <p><a href="/suppliers">← All suppliers</a></p>
      <span class="badge ${planClass(s.plan_name)}">${escapeHtml(s.plan_name)}</span>
      <h1>${escapeHtml(s.company)} (${escapeHtml(s.plan_name)})</h1>
      <dl class="facts">
        <dt>City:</dt><dd>${escapeHtml(s.city)}</dd>
        <dt>Category:</dt><dd>${escapeHtml(s.category_name)}</dd>
        <dt>Products:</dt><dd>${escapeHtml(s.products)}</dd>
        <dt>Minimum Order Quantity:</dt><dd>${escapeHtml(s.min_order_quantity)}</dd>
      </dl>
      <h2>About</h2>
      <p>${escapeHtml(s.about)}</p>
      <p class="note">To contact this supplier, post your requirement in the IndiaMART AI Assistant chat.</p>
      </article>`
      )
    );
  } catch (err) {
    res.status(500).send('Server error');
  }
});

app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
app.post('/api/auth/login', loginLimiter, h(async (req) => {
  const email = v.requireEmail(req.body.email);
  const password = v.requireString(req.body.password, 'password', { max: 200 });
  return loginUser(db, { email, password });
}));

app.get('/api/categories', h(async () => {
  const [rows] = await db.execute('SELECT * FROM categories ORDER BY category_id ASC');
  return { categories: rows };
}));

// ---------------------------------------------------------------------------
// Buyer chat (Module D): public
// ---------------------------------------------------------------------------
app.post('/api/chat/buyer', chatLimiter, h(async (req) => buyer.handleBuyerChat(db, req.body)));

app.post('/api/chat/buyer/confirm', chatLimiter, h(async (req) =>
  buyer.confirmBuyerRequirement(db, { actionId: req.body.actionId, ticketId: v.requireId(req.body.ticketId, 'ticketId') })
));

app.post('/api/chat/buyer/cancel', chatLimiter, h(async (req) =>
  buyer.cancelBuyerAction(db, { actionId: req.body.actionId, ticketId: v.requireId(req.body.ticketId, 'ticketId') })
));

// ---------------------------------------------------------------------------
// Supplier portal & chat (Module E): supplier login required, scoped to the token's supplierId
// ---------------------------------------------------------------------------
app.use('/api/supplier', requireAuth('supplier'));

app.get('/api/supplier/context', h(async (req) => {
  const data = await supplierChat.getSupplierContext(db, req.user.supplierId);
  const matches = await matching.listSupplierMatches(db, req.user.supplierId);
  return { supplier: data.supplier, matches };
}));

app.get('/api/supplier/matches/:matchId', h(async (req) => {
  const view = await matching.getSupplierMatchView(db, id(req, 'matchId'), req.user.supplierId);
  if (!view) throw Object.assign(new Error('Match not found'), { statusCode: 404 });
  return { match: view };
}));

app.post('/api/supplier/matches/:matchId/respond', h(async (req) => {
  const action = v.requireOneOf(req.body.action, 'action', ['accept', 'decline']);
  return matching.respondToMatch(db, id(req, 'matchId'), req.user.supplierId, action);
}));

app.post('/api/supplier/actions/:actionId/confirm', h(async (req) =>
  supplierChat.resolveSupplierAction(db, { actionId: id(req, 'actionId'), supplierId: req.user.supplierId, confirm: true })
));

app.post('/api/supplier/actions/:actionId/cancel', h(async (req) =>
  supplierChat.resolveSupplierAction(db, { actionId: id(req, 'actionId'), supplierId: req.user.supplierId, confirm: false })
));

app.post('/api/chat/supplier', requireAuth('supplier'), chatLimiter, h(async (req) =>
  supplierChat.handleSupplierChat(db, { ticketId: req.body.ticketId, message: req.body.message, supplierId: req.user.supplierId })
));

// ---------------------------------------------------------------------------
// Inbound email webhook (Module F): needs INBOUND_WEBHOOK_SECRET header or an admin token
// ---------------------------------------------------------------------------
app.post('/api/emails/inbound', (req, res, next) => {
  const secret = process.env.INBOUND_WEBHOOK_SECRET;
  if (secret && req.get('x-inbound-secret') === secret) return next();
  return requireAuth('admin')(req, res, next);
}, h(async (req) => {
  const b = req.body;
  return emailSvc.processInboundEmail(db, {
    messageIdHeader: v.requireString(b.messageIdHeader, 'messageIdHeader', { max: 255 }),
    inReplyTo: b.inReplyTo || null,
    threadId: b.threadId || null,
    gmailThreadId: b.gmailThreadId ? v.requireString(b.gmailThreadId, 'gmailThreadId', { max: 32 }) : null,
    sender: v.requireEmail(b.sender, 'sender'),
    recipient: b.recipient || null,
    subject: v.optionalString(b.subject, 'subject', { max: 255 }),
    bodyText: v.requireString(b.bodyText, 'bodyText', { max: 50000 }),
  });
}));

// ---------------------------------------------------------------------------
// Admin console: EVERY /api/admin route needs an admin login
// ---------------------------------------------------------------------------
app.use('/api/admin', requireAuth('admin'));

// Knowledge Brain (Module A)
app.get('/api/admin/knowledge', h(async () => ({ sources: await knowledge.listSources(db) })));

app.get('/api/admin/knowledge/chunks', h(async (req) => ({
  chunks: await knowledge.listChunks(db, { sourceId: req.query.sourceId || null, limit: req.query.limit }),
})));

app.get('/api/admin/knowledge/:id/pages', h(async (req) => ({ pages: await knowledge.listSourcePages(db, id(req)) })));

app.post('/api/admin/knowledge', h(async (req) => {
  const sourceType = v.requireOneOf(req.body.sourceType, 'sourceType', ['sitemap', 'webpage', 'custom_text']);
  const title = v.requireString(req.body.title, 'title', { max: 255 });
  if (sourceType === 'custom_text') {
    const rawText = v.requireString(req.body.rawText, 'text', { max: 200000 });
    return { sourceId: await knowledge.addKnowledgeSource(db, { sourceType, title, rawText }) };
  }
  const sourceUrl = v.requireString(req.body.sourceUrl, 'URL', { max: 1000 });
  if (!/^https?:\/\//i.test(sourceUrl)) throw v.badRequest('URL must start with http:// or https://');
  return knowledge.addWebSource(db, { sourceType, title, sourceUrl });
}));

app.post('/api/admin/knowledge/upload', upload.single('file'), h(async (req) => {
  if (!req.file) throw v.badRequest('File required');
  const text = await knowledge.extractDocumentText(req.file.buffer, req.file.originalname);
  if (!text.trim()) throw v.badRequest('No text could be read from this file');
  const sourceId = await knowledge.addKnowledgeSource(db, {
    sourceType: 'document',
    title: (req.body.title || req.file.originalname).slice(0, 255),
    rawText: text,
  });
  return { sourceId };
}));

app.patch('/api/admin/knowledge/:id/toggle', h(async (req) => {
  await knowledge.toggleSourceInclusion(db, id(req), req.body.isIncluded);
}));

app.delete('/api/admin/knowledge/:id', h(async (req) => {
  await knowledge.removeKnowledgeSource(db, id(req));
}));

app.post('/api/admin/knowledge/sync', h(async () => {
  const result = await knowledge.syncAllSources(db);
  return { message: result.errors.length ? `Synced with ${result.errors.length} page error(s)` : 'Knowledge Brain synced', errors: result.errors };
}));

app.post('/api/admin/knowledge/exclude-page', h(async (req) => {
  await knowledge.excludePageUrl(db, v.requireString(req.body.pageUrl, 'pageUrl', { max: 1000 }), req.body.sourceId || null);
}));

app.post('/api/admin/knowledge/include-page', h(async (req) => {
  await knowledge.includePageUrl(db, v.requireString(req.body.pageUrl, 'pageUrl', { max: 1000 }));
}));

// Rules & Skills (Module B)
app.get('/api/admin/rules-skills', h(async () => {
  const [rules] = await db.execute('SELECT * FROM rules ORDER BY rule_id DESC');
  const [skills] = await db.execute('SELECT * FROM skills ORDER BY skill_id DESC');
  return { rules, skills };
}));

app.post('/api/admin/rules', h(async (req) => ({
  ruleId: await rulesSkills.addRule(db, {
    ruleName: v.requireString(req.body.ruleName, 'ruleName', { max: 150 }),
    ruleText: v.requireString(req.body.ruleText, 'ruleText', { max: 5000 }),
  }),
})));

app.put('/api/admin/rules/:id', h(async (req) => {
  await rulesSkills.updateRule(db, id(req), {
    ruleName: v.requireString(req.body.ruleName, 'ruleName', { max: 150 }),
    ruleText: v.requireString(req.body.ruleText, 'ruleText', { max: 5000 }),
  });
}));

app.patch('/api/admin/rules/:id/toggle', h(async (req) => {
  await rulesSkills.toggleRule(db, id(req), req.body.isActive);
}));

app.get('/api/admin/rules/:id/versions', h(async (req) => ({ versions: await rulesSkills.getRuleVersions(db, id(req)) })));

app.post('/api/admin/skills', h(async (req) => ({
  skillId: await rulesSkills.addSkill(db, {
    skillName: v.requireString(req.body.skillName, 'skillName', { max: 150 }),
    triggerKeywords: v.requireString(req.body.triggerKeywords, 'triggerKeywords', { max: 1000 }),
    stepsText: v.requireString(req.body.stepsText, 'stepsText', { max: 10000 }),
  }),
})));

app.put('/api/admin/skills/:id', h(async (req) => {
  await rulesSkills.updateSkill(db, id(req), {
    skillName: v.requireString(req.body.skillName, 'skillName', { max: 150 }),
    triggerKeywords: v.requireString(req.body.triggerKeywords, 'triggerKeywords', { max: 1000 }),
    stepsText: v.requireString(req.body.stepsText, 'stepsText', { max: 10000 }),
  });
}));

app.patch('/api/admin/skills/:id/toggle', h(async (req) => {
  await rulesSkills.toggleSkill(db, id(req), req.body.isActive);
}));

app.get('/api/admin/skills/:id/versions', h(async (req) => ({ versions: await rulesSkills.getSkillVersions(db, id(req)) })));

// BYOK AI keys (Module C): the key itself is never returned
app.get('/api/admin/keys', h(async () => ({ keys: await aiKeys.listKeys(db) })));

app.post('/api/admin/keys', h(async (req) => {
  const provider = v.requireOneOf(req.body.provider, 'provider', aiKeys.PROVIDERS);
  const modelName = v.requireString(req.body.modelName, 'modelName', { max: 100 });
  const apiKey = v.requireString(req.body.apiKey, 'apiKey', { min: 8, max: 500 });
  const keyId = await aiKeys.addKey(db, { provider, modelName, apiKey, priorityOrder: req.body.priorityOrder });
  return { keyId, masked: aiKeys.maskKey(apiKey) };
}));

app.post('/api/admin/keys/test', h(async (req) => {
  const provider = v.requireOneOf(req.body.provider, 'provider', aiKeys.PROVIDERS);
  const modelName = v.requireString(req.body.modelName, 'modelName', { max: 100 });
  const apiKey = v.requireString(req.body.apiKey, 'apiKey', { min: 8, max: 500 });
  return aiKeys.testKey(provider, modelName, apiKey, db);
}));

app.post('/api/admin/keys/:id/test', h(async (req) => aiKeys.testSavedKey(db, id(req))));
app.post('/api/admin/keys/:id/make-main', h(async (req) => { await aiKeys.makeMainKey(db, id(req)); }));
app.post('/api/admin/keys/:id/move', h(async (req) => {
  await aiKeys.moveKey(db, id(req), v.requireOneOf(req.body.direction, 'direction', ['up', 'down']));
}));
app.patch('/api/admin/keys/:id', h(async (req) => {
  if (req.body.isActive !== undefined) await aiKeys.setKeyActive(db, id(req), req.body.isActive);
  if (req.body.modelName !== undefined) await aiKeys.updateKeyModel(db, id(req), v.requireString(req.body.modelName, 'modelName', { max: 100 }));
}));
app.delete('/api/admin/keys/:id', h(async (req) => { await aiKeys.deleteKey(db, id(req)); }));

// Tickets (Module G / H1)
app.get('/api/admin/tickets', h(async (req) => ({
  tickets: await admin.listTickets(db, { status: req.query.status || null, channel: req.query.channel || null, limit: req.query.limit }),
})));
app.get('/api/admin/tickets/:id/messages', h(async (req) => ({ messages: await admin.getTicketMessages(db, id(req)) })));
app.patch('/api/admin/tickets/:id/status', h(async (req) => { await admin.setTicketStatus(db, id(req), req.body.status); }));

// Answers: Good / Bad -> lessons (H3)
app.post('/api/admin/messages/:id/feedback', h(async (req) => {
  const rating = v.requireOneOf(req.body.rating, 'rating', ['good', 'bad']);
  const correctAnswer = rating === 'bad' ? v.requireString(req.body.correctAnswer, 'correctAnswer', { max: 10000 }) : null;
  return admin.markAnswer(db, { messageId: id(req), rating, correctAnswer });
}));

// Emails (Module F)
app.get('/api/admin/emails', h(async () => ({ emails: await admin.listEmails(db), inbox: inbox.inboxStatus() })));
app.post('/api/admin/emails/poll', h(async () => inbox.pollInbox(db)));

// Drafts (H2)
app.get('/api/admin/drafts', h(async () => ({ drafts: await admin.getPendingDrafts(db) })));
app.post('/api/admin/drafts/:id/review', h(async (req) => admin.reviewDraft(db, {
  messageId: id(req),
  action: req.body.action,
  editedText: req.body.editedText ?? null,
})));

// Lessons (H3)
app.get('/api/admin/lessons', h(async () => ({ lessons: await admin.listLessons(db) })));
app.post('/api/admin/lessons', h(async (req) => ({ lessonId: await admin.saveLesson(db, req.body) })));
app.patch('/api/admin/lessons/:id', h(async (req) => { await admin.setLessonActive(db, id(req), req.body.isActive); }));
app.post('/api/admin/lessons/ask-again', h(async (req) => admin.askQuestionAgain(db, req.body)));

// Matching (Part 0): run the matching script / notify suppliers
app.post('/api/admin/requirements/:id/notify', h(async (req) => matching.notifyMatchedSuppliers(db, id(req))));

// Analytics (H4)
app.get('/api/admin/analytics', h(async () => admin.getAnalytics(db)));

app.use('/api', (req, res) => res.status(404).json({ success: false, error: 'Not found' }));

async function start() {
  const PORT = Number(process.env.PORT || 8000);
  app.listen(PORT, () => {
    console.log(`IndiaMART AI Assistant running on http://localhost:${PORT}`);
    inbox.startInboxPolling(db);
    // First boot: learn the supplier pages and the sample website.
    db.execute('SELECT COUNT(*) AS c FROM knowledge_chunks')
      .then(([[row]]) => (Number(row.c) === 0 ? knowledge.syncAllSources(db) : null))
      .then((r) => r && console.log(`Knowledge Brain synced${r.errors.length ? ` (${r.errors.length} errors)` : ''}`))
      .catch((err) => console.error('Initial knowledge sync failed:', err.message));
  });
}

if (require.main === module) start();

module.exports = { app, start, escapeHtml };
