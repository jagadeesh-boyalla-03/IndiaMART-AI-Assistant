/**
 * IndiaMART Requirement Matching Service (Part 0)
 *
 * Rules:
 * 1. Match new requirement to active suppliers in the same category,
 *    same city first, then by best plan priority (lowest priority number).
 * 2. Each match starts with notification_status = '' and match_status = 'pending'.
 * 3. When notified by email: notification_status = 'notified', match_status = 'notified'.
 * 4. Before accepting, supplier sees only partial requirement (no phone, no email).
 * 5. Accept -> 'accepted', unless 7 suppliers already accepted -> 'closed'.
 * 6. Decline -> 'declined'.
 */

/**
 * Matches a requirement to eligible active suppliers.
 * @param {object} db - MySQL2 promise pool/connection
 * @param {number} requirementId
 * @returns {Promise<Array>} Created match rows
 */
async function matchRequirement(db, requirementId) {
  const [reqRows] = await db.execute(
    'SELECT requirement_id, category_id, city FROM requirements WHERE requirement_id = ?',
    [requirementId]
  );

  if (reqRows.length === 0) {
    throw new Error(`Requirement #${requirementId} not found`);
  }

  const requirement = reqRows[0];

  const [suppliers] = await db.execute(
    `SELECT s.supplier_id, s.city, mp.priority
     FROM suppliers s
     JOIN membership_plans mp ON s.plan_id = mp.plan_id
     WHERE s.category_id = ? AND s.status = 'active'
     ORDER BY (LOWER(s.city) = LOWER(?)) DESC, mp.priority ASC, s.supplier_id ASC`,
    [requirement.category_id, requirement.city]
  );

  const createdMatches = [];
  for (const supplier of suppliers) {
    const [result] = await db.execute(
      `INSERT INTO requirement_matches (requirement_id, supplier_id, notification_status, match_status)
       VALUES (?, ?, '', 'pending')`,
      [requirement.requirement_id, supplier.supplier_id]
    );
    createdMatches.push({
      match_id: result.insertId,
      requirement_id: requirement.requirement_id,
      supplier_id: supplier.supplier_id,
      match_status: 'pending',
    });
  }

  return createdMatches;
}

/**
 * Marks a match as notified after email dispatch.
 * @param {object} db
 * @param {number} matchId
 */
async function markMatchNotified(db, matchId) {
  await db.execute(
    `UPDATE requirement_matches
     SET notification_status = 'notified', match_status = 'notified'
     WHERE match_id = ?`,
    [matchId]
  );
}

/**
 * Returns requirement details visible to a supplier.
 * Hides buyer phone & email until match_status = 'accepted'.
 * @param {object} db
 * @param {number} matchId
 * @param {number} supplierId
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

  if (rows.length === 0) {
    return null;
  }

  const row = rows[0];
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
    return {
      ...baseView,
      buyer_name: row.buyer_name,
      email: row.email,
      phone: row.phone,
    };
  }

  return baseView;
}

/**
 * Handles supplier Accept or Decline action.
 * Enforces the 7-supplier acceptance cap ('closed' if >= 7 already accepted).
 * @param {object} db
 * @param {number} matchId
 * @param {number} supplierId
 * @param {'accept' | 'decline'} action
 * @returns {Promise<{match_id: number, match_status: string}>}
 */
async function respondToMatch(db, matchId, supplierId, action) {
  const [rows] = await db.execute(
    `SELECT match_id, requirement_id, match_status
     FROM requirement_matches
     WHERE match_id = ? AND supplier_id = ?`,
    [matchId, supplierId]
  );

  if (rows.length === 0) {
    throw new Error('Match not found for this supplier');
  }

  const match = rows[0];

  if (action === 'decline') {
    await db.execute(
      `UPDATE requirement_matches SET match_status = 'declined' WHERE match_id = ?`,
      [matchId]
    );
    return { match_id: matchId, match_status: 'declined' };
  }

  if (action === 'accept') {
    const [countRows] = await db.execute(
      `SELECT COUNT(*) AS accepted_count
       FROM requirement_matches
       WHERE requirement_id = ? AND match_status = 'accepted'`,
      [match.requirement_id]
    );

    const acceptedCount = countRows[0].accepted_count;
    const newStatus = acceptedCount >= 7 ? 'closed' : 'accepted';

    await db.execute(
      `UPDATE requirement_matches SET match_status = ? WHERE match_id = ?`,
      [newStatus, matchId]
    );
    return { match_id: matchId, match_status: newStatus };
  }

  throw new Error(`Invalid action: ${action}`);
}

module.exports = {
  matchRequirement,
  markMatchNotified,
  getSupplierMatchView,
  respondToMatch,
};
