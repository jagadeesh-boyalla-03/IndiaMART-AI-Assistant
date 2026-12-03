require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./db');

const { handleBuyerChat, confirmAndCreateRequirement } = require('./services/buyerChatService');
const {
  addKnowledgeSource,
  toggleSourceInclusion,
  removeKnowledgeSource,
  syncAllSources,
} = require('./services/knowledgeService');
const {
  addRule,
  updateRule,
  toggleRule,
  addSkill,
  updateSkill,
  toggleSkill,
} = require('./services/rulesSkillsService');
const { encryptKey, maskKey, testKey } = require('./services/aiProviderService');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/health', (req, res) => res.json({ status: 'ok' }));

// --- Buyer Chat (Module D) ---
app.post('/api/chat/buyer', async (req, res) => {
  try {
    const result = await handleBuyerChat(db, req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/requirements/confirm', async (req, res) => {
  try {
    const result = await confirmAndCreateRequirement(db, req.body);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.get('/api/categories', async (req, res) => {
  try {
    const [rows] = await db.execute('SELECT * FROM categories ORDER BY category_id ASC');
    res.json({ success: true, categories: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Knowledge Brain (Module A) ---
app.get('/api/admin/knowledge', async (req, res) => {
  try {
    const [rows] = await db.execute('SELECT * FROM knowledge_sources ORDER BY source_id DESC');
    res.json({ success: true, sources: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/knowledge', async (req, res) => {
  try {
    const sourceId = await addKnowledgeSource(db, req.body);
    res.json({ success: true, sourceId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/admin/knowledge/:id/toggle', async (req, res) => {
  try {
    await toggleSourceInclusion(db, req.params.id, req.body.isIncluded);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/admin/knowledge/:id', async (req, res) => {
  try {
    await removeKnowledgeSource(db, req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/knowledge/sync', async (req, res) => {
  try {
    await syncAllSources(db);
    res.json({ success: true, message: 'Knowledge Brain synced' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Rules & Skills (Module B) ---
app.get('/api/admin/rules-skills', async (req, res) => {
  try {
    const [rules] = await db.execute('SELECT * FROM rules ORDER BY rule_id DESC');
    const [skills] = await db.execute('SELECT * FROM skills ORDER BY skill_id DESC');
    res.json({ success: true, rules, skills });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/rules', async (req, res) => {
  try {
    const ruleId = await addRule(db, req.body);
    res.json({ success: true, ruleId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/admin/rules/:id', async (req, res) => {
  try {
    await updateRule(db, req.params.id, req.body);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/admin/rules/:id/toggle', async (req, res) => {
  try {
    await toggleRule(db, req.params.id, req.body.isActive);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/skills', async (req, res) => {
  try {
    const skillId = await addSkill(db, req.body);
    res.json({ success: true, skillId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.put('/api/admin/skills/:id', async (req, res) => {
  try {
    await updateSkill(db, req.params.id, req.body);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.patch('/api/admin/skills/:id/toggle', async (req, res) => {
  try {
    await toggleSkill(db, req.params.id, req.body.isActive);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- BYOK AI Keys (Module C) ---
app.get('/api/admin/keys', async (req, res) => {
  try {
    const [rows] = await db.execute(
      `SELECT key_id, provider, model_name, priority_order, is_active, last_tested_status, created_at
       FROM ai_keys ORDER BY priority_order ASC`
    );
    res.json({ success: true, keys: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/keys', async (req, res) => {
  try {
    const { provider, modelName, apiKey, priorityOrder = 1 } = req.body;
    const encrypted = encryptKey(apiKey);
    const [result] = await db.execute(
      `INSERT INTO ai_keys (provider, model_name, encrypted_key, priority_order, is_active)
       VALUES (?, ?, ?, ?, TRUE)`,
      [provider, modelName, encrypted, priorityOrder]
    );
    res.json({ success: true, keyId: result.insertId, masked: maskKey(apiKey) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/keys/test', async (req, res) => {
  try {
    const { provider, modelName, apiKey } = req.body;
    const result = await testKey(provider, modelName, apiKey);
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Tickets (Module G) ---
app.get('/api/admin/tickets', async (req, res) => {
  try {
    const [rows] = await db.execute('SELECT * FROM tickets ORDER BY ticket_id DESC');
    res.json({ success: true, tickets: rows });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

const PORT = process.env.PORT || 8000;
app.listen(PORT, () => {
  console.log(`IndiaMART AI Assistant running on http://localhost:${PORT}`);
});
