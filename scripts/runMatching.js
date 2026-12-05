/**
 * IndiaMART matching script (Part 0).
 *   npm run match                 -> matches every requirement that has no matches yet
 *   npm run match -- 21           -> matches requirement #21
 *   npm run match -- 21 --notify  -> matches #21 and emails the matched suppliers (status -> notified)
 *   npm run match -- --notify     -> also emails every pending, not-yet-notified match
 */
require('dotenv').config();
const db = require('../src/db');
const { matchRequirement, notifyMatchedSuppliers } = require('../src/services/matchingService');

async function main() {
  const args = process.argv.slice(2);
  const notify = args.includes('--notify');
  const ids = args.filter((a) => /^\d+$/.test(a)).map(Number);

  let targets = ids;
  if (targets.length === 0) {
    const [rows] = await db.execute(
      `SELECT requirement_id FROM requirements r
       WHERE NOT EXISTS (SELECT 1 FROM requirement_matches rm WHERE rm.requirement_id = r.requirement_id)`
    );
    targets = rows.map((r) => r.requirement_id);
  }

  for (const id of targets) {
    const created = await matchRequirement(db, id);
    console.log(`Requirement #${id}: ${created.length} new matches`);
    created.forEach((m, i) => console.log(`  ${i + 1}. supplier #${m.supplier_id} (${m.city}, plan priority ${m.priority}) -> pending`));
  }

  if (notify) {
    let notifyIds = ids;
    if (notifyIds.length === 0) {
      const [rows] = await db.execute(
        `SELECT DISTINCT requirement_id FROM requirement_matches WHERE match_status = 'pending' AND (notification_status IS NULL OR notification_status = '')`
      );
      notifyIds = rows.map((r) => r.requirement_id);
    }
    for (const id of notifyIds) {
      const r = await notifyMatchedSuppliers(db, id);
      console.log(`Requirement #${id}: notified ${r.notified}/${r.total}${r.failures.length ? ` (failed: ${r.failures.map((f) => f.reason).join('; ')})` : ''}`);
    }
  }
  await db.end();
}

main().catch(async (err) => {
  console.error('Matching failed:', err.message);
  await db.end().catch(() => {});
  process.exit(1);
});
