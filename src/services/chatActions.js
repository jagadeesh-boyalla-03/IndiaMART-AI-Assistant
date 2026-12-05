/**
 * Helpers for the small text protocol the AI uses to propose actions.
 * The AI ends its reply with a single line such as
 *   REQUIREMENT_DRAFT: {"buyer_name": "...", ...}
 * The server strips that line, validates it, stores it in `pending_actions`
 * and shows the user a preview with a Confirm button. Nothing is saved before Confirm.
 */

function extractTaggedJson(text, tag) {
  const src = String(text || '');
  const re = new RegExp(`^\\s*\\**${tag}\\**\\s*:\\s*(\\{.*\\})\\s*$`, 'm');
  const m = src.match(re);
  if (!m) return { text: src.trim(), data: null };
  let data = null;
  try {
    data = JSON.parse(m[1]);
  } catch {
    data = null;
  }
  return { text: src.replace(m[0], '').trim(), data };
}

function extractNeedsHuman(text) {
  const src = String(text || '');
  const re = /^\s*\**NEEDS_HUMAN\**\s*:?\s*/m;
  if (!re.test(src)) return { text: src.trim(), needsHuman: false };
  return { text: src.replace(re, '').trim(), needsHuman: true };
}

async function createPendingAction(db, { ticketId, actionType, supplierId = null, payload }) {
  const [res] = await db.execute(
    `INSERT INTO pending_actions (ticket_id, action_type, supplier_id, payload, status)
     VALUES (?, ?, ?, ?, 'pending')`,
    [ticketId, actionType, supplierId, JSON.stringify(payload)]
  );
  return res.insertId;
}

async function getPendingAction(db, actionId) {
  const [rows] = await db.execute(
    `SELECT action_id, ticket_id, action_type, supplier_id, payload, status FROM pending_actions WHERE action_id = ?`,
    [actionId]
  );
  if (rows.length === 0) return null;
  const row = rows[0];
  if (typeof row.payload === 'string') row.payload = JSON.parse(row.payload);
  return row;
}

/** Atomically moves a pending action to confirmed/cancelled. Returns false if it was already used. */
async function resolvePendingAction(db, actionId, status) {
  const [res] = await db.execute(
    `UPDATE pending_actions SET status = ?, resolved_at = NOW() WHERE action_id = ? AND status = 'pending'`,
    [status, actionId]
  );
  return res.affectedRows === 1;
}

module.exports = {
  extractTaggedJson,
  extractNeedsHuman,
  createPendingAction,
  getPendingAction,
  resolvePendingAction,
};
