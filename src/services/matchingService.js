/**
 * IndiaMART Requirement Matching Service (Part 0)
 *
 * Rules:
 * 1. Match a new requirement to ACTIVE suppliers in the SAME CATEGORY,
 *    same city first, then by best plan priority (lowest priority number).
 * 2. Each match starts with notification_status = '' and match_status = 'pending'.
 * 3. When the supplier is notified by email: notification_status = 'notified', match_status = 'notified'.
 * 4. Before accepting, the supplier sees only part of the requirement (no phone, no email).
 * 5. Accept -> 'accepted', unless 7 suppliers already accepted -> 'closed'.
 * 6. Decline -> 'declined'.
 */

const email = require('./emailService');

const MAX_ACCEPTS = 7;

/**
 * Pure ordering function: same city first, then lower plan priority, then supplier_id.
 * Kept separate so the city-order rule can be unit tested without a database.
 */
function rankSuppliers(suppliers, city) {
  const target = String(city || '').trim().toLowerCase();
  return [...suppliers].sort((a, b) => {
    const aSame = String(a.city || '').trim().toLowerCase() === target ? 1 : 0;
    const bSame = String(b.city || '').trim().toLowerCase() === target ? 1 : 0;
    if (aSame !== bSame) return bSame - aSame;
    if (Number(a.priority) !== Number(b.priority)) return Number(a.priority) - Number(b.priority);
    return Number(a.supplier_id) - Number(b.supplier_id);
  });
}

/**
 * Matches a requirement to eligible active suppliers. Safe to run twice: existing matches are kept.
 * @returns {Promise<Array>} newly created match rows, in ranking order
 */
async function matchRequirement(db, requirementId) {
  const [reqRows] = await db.execute(
    'SELECT requirement_id, category_id, city FROM requirements WHERE requirement_id = ?',
    [requirementId]
  );
  if (reqRows.length === 0) throw new Error(`Requirement #${requirementId} not found`);
  const requirement = reqRows[0];

  const [candidates] = await db.execute(
    `SELECT s.supplier_id, s.city, mp.priority
     FROM suppliers s
     JOIN membership_plans mp ON s.plan_id = mp.plan_id
     WHERE s.category_id = ? AND s.status = 'active'`,
    [requirement.category_id]
  );
  const [existing] = await db.execute(
    'SELECT supplier_id FROM requirement_matches WHERE requirement_id = ?',
    [requirement.requirement_id]
  );
  const already = new Set(existing.map((r) => Number(r.supplier_id)));

  const createdMatches = [];
  for (const supplier of rankSuppliers(candidates, requirement.city)) {
    if (already.has(Number(supplier.supplier_id))) continue;
    const [result] = await db.execute(
      `INSERT INTO requirement_matches (requirement_id, supplier_id, notification_status, match_status)
       VALUES (?, ?, '', 'pending')`,
      [requirement.requirement_id, supplier.supplier_id]
    );
    createdMatches.push({
      match_id: result.insertId,
      requirement_id: requirement.requirement_id,
      supplier_id: supplier.supplier_id,
      city: supplier.city,
      priority: supplier.priority,
      match_status: 'pending',
    });
  }
  return createdMatches;
}

async function markMatchNotified(db, matchId) {
  await db.execute(
    `UPDATE requirement_matches
     SET notification_status = 'notified', match_status = 'notified'
     WHERE match_id = ? AND match_status = 'pending'`,
    [matchId]
  );
}

/**
 * Emails every pending (not yet notified) supplier of a requirement with the PARTIAL requirement
 * (product, quantity, city: never the buyer's phone or email). Only a successfully sent email
 * moves the match to 'notified'.
 */
async function notifyMatchedSuppliers(db, requirementId) {
  const [rows] = await db.execute(
    `SELECT rm.match_id, s.supplier_id, s.email AS supplier_email, s.first_name, s.company,
            r.requirement_id, r.product_needed, r.quantity, r.city
     FROM requirement_matches rm
     JOIN suppliers s ON rm.supplier_id = s.supplier_id
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.requirement_id = ? AND rm.match_status = 'pending' AND (rm.notification_status IS NULL OR rm.notification_status = '')`,
    [requirementId]
  );

  const base = (process.env.PUBLIC_BASE_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 8000}`).replace(/\/+$/, '');
  let notified = 0;
  const failures = [];
  for (const row of rows) {
    const subject = `New buyer requirement #${row.requirement_id}: ${row.product_needed}`;
    const text = `Hello ${row.first_name},\n\nA buyer on IndiaMART needs:\n- Product: ${row.product_needed}\n- Quantity: ${row.quantity}\n- City: ${row.city}\n\nLog in to your Supplier Portal to Accept or Decline: ${base}/#supplier\nBuyer contact details are shown after you accept.\n\nIndiaMART AI Assistant`;
    try {
      const status = await email.sendRealEmail({ to: row.supplier_email, subject, text });
      if (status.sent) {
        await email.logOutboundEmail(db, {
          ticketId: null,
          messageIdHeader: status.messageId,
          recipient: row.supplier_email,
          subject,
          bodyText: text,
        });
        await markMatchNotified(db, row.match_id);
        notified += 1;
      } else {
        failures.push({ matchId: row.match_id, reason: status.reason });
      }
    } catch (err) {
      failures.push({ matchId: row.match_id, reason: err.message });
    }
  }
  return { total: rows.length, notified, failures };
}

/**
 * Requirement details visible to a supplier. Buyer name, phone and email only after accepting.
 * Returns null when the match does not belong to this supplier.
 */
async function getSupplierMatchView(db, matchId, supplierId) {
  const [rows] = await db.execute(
    `SELECT rm.match_id, rm.match_status, rm.notification_status, rm.quote_amount,
            r.requirement_id, r.product_needed, r.quantity, r.city,
            r.buyer_name, r.email, r.phone
     FROM requirement_matches rm
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.match_id = ? AND rm.supplier_id = ?`,
    [matchId, supplierId]
  );
  if (rows.length === 0) return null;
  return toSupplierView(rows[0]);
}

function toSupplierView(row) {
  const baseView = {
    match_id: row.match_id,
    requirement_id: row.requirement_id,
    match_status: row.match_status,
    notification_status: row.notification_status,
    quote_amount: row.quote_amount,
    product_needed: row.product_needed,
    quantity: row.quantity,
    city: row.city,
  };
  if (row.match_status === 'accepted') {
    return { ...baseView, buyer_name: row.buyer_name, email: row.email, phone: row.phone };
  }
  return baseView;
}

/** All matches of one supplier, each as a partial or full view depending on status. */
async function listSupplierMatches(db, supplierId) {
  const [rows] = await db.execute(
    `SELECT rm.match_id, rm.match_status, rm.notification_status, rm.quote_amount,
            r.requirement_id, r.product_needed, r.quantity, r.city,
            r.buyer_name, r.email, r.phone
     FROM requirement_matches rm
     JOIN requirements r ON rm.requirement_id = r.requirement_id
     WHERE rm.supplier_id = ?
     ORDER BY rm.match_id DESC`,
    [supplierId]
  );
  return rows.map(toSupplierView);
}

/**
 * Supplier Accept or Decline. Only a 'pending' or 'notified' match can be answered.
 * Accept counts already-accepted suppliers inside a locked transaction (7-accept cap).
 */
async function respondToMatch(db, matchId, supplierId, action) {
  if (action !== 'accept' && action !== 'decline') throw new Error(`Invalid action: ${action}`);

  const [rows] = await db.execute(
    `SELECT match_id, requirement_id, match_status
     FROM requirement_matches
     WHERE match_id = ? AND supplier_id = ?`,
    [matchId, supplierId]
  );
  if (rows.length === 0) {
    const err = new Error('Match not found for this supplier');
    err.statusCode = 404;
    throw err;
  }
  const match = rows[0];
  if (!['pending', 'notified'].includes(match.match_status)) {
    const err = new Error(`This requirement is already ${match.match_status}.`);
    err.statusCode = 409;
    throw err;
  }

  if (action === 'decline') {
    await db.execute(`UPDATE requirement_matches SET match_status = 'declined' WHERE match_id = ?`, [matchId]);
    return { match_id: matchId, match_status: 'declined' };
  }

  const conn = typeof db.getConnection === 'function' ? await db.getConnection() : null;
  const executor = conn || db;
  try {
    if (conn) await conn.beginTransaction();
    // Lock this requirement's match rows so two suppliers can't both become the 7th accept.
    await executor.execute(
      `SELECT match_id FROM requirement_matches WHERE requirement_id = ? FOR UPDATE`,
      [match.requirement_id]
    );
    const [countRows] = await executor.execute(
      `SELECT COUNT(*) AS accepted_count
       FROM requirement_matches
       WHERE requirement_id = ? AND match_status = 'accepted'`,
      [match.requirement_id]
    );
    const acceptedCount = Number(countRows[0].accepted_count);
    const newStatus = acceptedCount >= MAX_ACCEPTS ? 'closed' : 'accepted';
    await executor.execute(`UPDATE requirement_matches SET match_status = ? WHERE match_id = ?`, [newStatus, matchId]);
    if (conn) await conn.commit();
    return { match_id: matchId, match_status: newStatus };
  } catch (err) {
    if (conn) await conn.rollback();
    throw err;
  } finally {
    if (conn) conn.release();
  }
}

module.exports = {
  MAX_ACCEPTS,
  rankSuppliers,
  matchRequirement,
  markMatchNotified,
  notifyMatchedSuppliers,
  getSupplierMatchView,
  listSupplierMatches,
  respondToMatch,
};
