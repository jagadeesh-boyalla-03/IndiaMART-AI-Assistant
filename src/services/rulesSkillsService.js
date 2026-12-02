/**
 * Module B: Skills & Rules Service
 * Admin adds plain-text rules and step-by-step skills.
 * Each rule/skill can be toggled on/off, and every edit increments its version.
 */

async function addRule(db, { ruleName, ruleText }) {
  const [res] = await db.execute(
    `INSERT INTO rules (rule_name, rule_text, is_active, version) VALUES (?, ?, TRUE, 1)`,
    [ruleName, ruleText]
  );
  return res.insertId;
}

async function updateRule(db, ruleId, { ruleName, ruleText }) {
  await db.execute(
    `UPDATE rules SET rule_name = ?, rule_text = ?, version = version + 1 WHERE rule_id = ?`,
    [ruleName, ruleText, ruleId]
  );
}

async function toggleRule(db, ruleId, isActive) {
  await db.execute(`UPDATE rules SET is_active = ? WHERE rule_id = ?`, [Boolean(isActive), ruleId]);
}

async function addSkill(db, { skillName, triggerKeywords, stepsText }) {
  const [res] = await db.execute(
    `INSERT INTO skills (skill_name, trigger_keywords, steps_text, is_active, version)
     VALUES (?, ?, ?, TRUE, 1)`,
    [skillName, triggerKeywords, stepsText]
  );
  return res.insertId;
}

async function updateSkill(db, skillId, { skillName, triggerKeywords, stepsText }) {
  await db.execute(
    `UPDATE skills
     SET skill_name = ?, trigger_keywords = ?, steps_text = ?, version = version + 1
     WHERE skill_id = ?`,
    [skillName, triggerKeywords, stepsText, skillId]
  );
}

async function toggleSkill(db, skillId, isActive) {
  await db.execute(`UPDATE skills SET is_active = ? WHERE skill_id = ?`, [Boolean(isActive), skillId]);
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
  addSkill,
  updateSkill,
  toggleSkill,
  getActiveRulesAndSkills,
};
