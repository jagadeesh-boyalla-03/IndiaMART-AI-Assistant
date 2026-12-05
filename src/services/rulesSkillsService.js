/**
 * Module B: Skills & Rules Service
 * Admin adds plain-text rules and step-by-step skills.
 * Each rule/skill can be toggled on/off, and every change is saved as a new version
 * in `rules_versions` / `skills_versions` preserving previous content.
 */

async function recordRuleVersion(db, ruleId) {
  const [rows] = await db.execute(
    `SELECT rule_name, rule_text, is_active, version FROM rules WHERE rule_id = ?`,
    [ruleId]
  );
  if (rows.length > 0) {
    const r = rows[0];
    await db.execute(
      `INSERT INTO rules_versions (rule_id, version_number, rule_name, rule_text, is_active)
       VALUES (?, ?, ?, ?, ?)`,
      [ruleId, r.version, r.rule_name, r.rule_text, r.is_active]
    );
  }
}

async function recordSkillVersion(db, skillId) {
  const [rows] = await db.execute(
    `SELECT skill_name, trigger_keywords, steps_text, is_active, version FROM skills WHERE skill_id = ?`,
    [skillId]
  );
  if (rows.length > 0) {
    const s = rows[0];
    await db.execute(
      `INSERT INTO skills_versions (skill_id, version_number, skill_name, trigger_keywords, steps_text, is_active)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [skillId, s.version, s.skill_name, s.trigger_keywords, s.steps_text, s.is_active]
    );
  }
}

async function addRule(db, { ruleName, ruleText }) {
  const [res] = await db.execute(
    `INSERT INTO rules (rule_name, rule_text, is_active, version) VALUES (?, ?, TRUE, 1)`,
    [ruleName, ruleText]
  );
  await recordRuleVersion(db, res.insertId);
  return res.insertId;
}

async function updateRule(db, ruleId, { ruleName, ruleText }) {
  await db.execute(
    `UPDATE rules SET rule_name = ?, rule_text = ?, version = version + 1 WHERE rule_id = ?`,
    [ruleName, ruleText, ruleId]
  );
  await recordRuleVersion(db, ruleId);
}

async function toggleRule(db, ruleId, isActive) {
  await db.execute(
    `UPDATE rules SET is_active = ?, version = version + 1 WHERE rule_id = ?`,
    [Boolean(isActive), ruleId]
  );
  await recordRuleVersion(db, ruleId);
}

async function getRuleVersions(db, ruleId) {
  const [rows] = await db.execute(
    `SELECT * FROM rules_versions WHERE rule_id = ? ORDER BY version_number DESC`,
    [ruleId]
  );
  return rows;
}

async function addSkill(db, { skillName, triggerKeywords, stepsText }) {
  const [res] = await db.execute(
    `INSERT INTO skills (skill_name, trigger_keywords, steps_text, is_active, version)
     VALUES (?, ?, ?, TRUE, 1)`,
    [skillName, triggerKeywords, stepsText]
  );
  await recordSkillVersion(db, res.insertId);
  return res.insertId;
}

async function updateSkill(db, skillId, { skillName, triggerKeywords, stepsText }) {
  await db.execute(
    `UPDATE skills
     SET skill_name = ?, trigger_keywords = ?, steps_text = ?, version = version + 1
     WHERE skill_id = ?`,
    [skillName, triggerKeywords, stepsText, skillId]
  );
  await recordSkillVersion(db, skillId);
}

async function toggleSkill(db, skillId, isActive) {
  await db.execute(
    `UPDATE skills SET is_active = ?, version = version + 1 WHERE skill_id = ?`,
    [Boolean(isActive), skillId]
  );
  await recordSkillVersion(db, skillId);
}

async function getSkillVersions(db, skillId) {
  const [rows] = await db.execute(
    `SELECT * FROM skills_versions WHERE skill_id = ? ORDER BY version_number DESC`,
    [skillId]
  );
  return rows;
}

async function getActiveRulesAndSkills(db) {
  const [rules] = await db.execute(
    `SELECT rule_id, rule_name, rule_text, version FROM rules WHERE is_active = TRUE`
  );
  const [skills] = await db.execute(
    `SELECT skill_id, skill_name, trigger_keywords, steps_text, version FROM skills WHERE is_active = TRUE`
  );
  return { rules, skills };
}

module.exports = {
  addRule,
  updateRule,
  toggleRule,
  getRuleVersions,
  addSkill,
  updateSkill,
  toggleSkill,
  getSkillVersions,
  getActiveRulesAndSkills,
};
