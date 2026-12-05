/**
 * Module H: Admin Console Service
 * - All tickets with every message and every AI answer.
 * - Drafts queue: edit, approve & send, or reject.
 * - Good/Bad on any AI answer. Bad -> admin writes the right answer -> saved as a lesson,
 *   which every channel (buyer chat, supplier chat, email) uses first next time.
 *   "Ask this question again" returns the old and new answers side by side.
 * - Analytics: unanswered questions, requirements created by chat, quotes sent, tickets/day, AI cost/day.
 */

const ai = require('./aiProviderService');
const { sendEmailReply } = require('./emailService');
const { searchKnowledge } = require('./knowledgeService');
const { getActiveRulesAndSkills } = require('./rulesSkillsService');
const { updateTicketStatus } = require('./ticketService');
const v = require('../middleware/validate');

const TICKET_STATUSES = ['open', 'answered', 'needs_human', 'closed'];

async function listTickets(db, { status = null, channel = null, limit = 200 } = {}) {
  const where = [];
  const params = [];
  if (status) {
    where.push('t.status = ?');
    params.push(v.requireOneOf(status, 'status', TICKET_STATUSES));
  }
  if (channel) {
    where.push('t.channel = ?');
    params.push(v.requireOneOf(channel, 'channel', ['chat', 'email']));
  }
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const [rows] = await db.execute(
    `SELECT t.ticket_id, t.channel, t.user_type, t.supplier_id, t.requirement_id, t.status, t.created_at, t.updated_at,
            s.company AS supplier_company,
            (SELECT COUNT(*) FROM ticket_messages m WHERE m.ticket_id = t.ticket_id) AS message_count,
            (SELECT LEFT(m.masked_text, 160) FROM ticket_messages m WHERE m.ticket_id = t.ticket_id AND m.sender_type = 'user'
             ORDER BY m.message_id ASC LIMIT 1) AS first_question
     FROM tickets t
     LEFT JOIN suppliers s ON t.supplier_id = s.supplier_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY t.ticket_id DESC
     LIMIT ${lim}`,
    params
  );
  return rows;
}

async function getTicketMessages(db, ticketId) {
  const [rows] = await db.execute(
    `SELECT message_id, sender_type, masked_text AS message_text, is_draft, draft_status, feedback, created_at
     FROM ticket_messages WHERE ticket_id = ? ORDER BY message_id ASC`,
    [ticketId]
  );
  return rows;
}

async function setTicketStatus(db, ticketId, status) {
  v.requireOneOf(status, 'status', TICKET_STATUSES);
  await updateTicketStatus(db, ticketId, status);
}

async function getPendingDrafts(db) {
  const [rows] = await db.execute(
    `SELECT tm.message_id, tm.ticket_id, tm.message_text, tm.created_at,
            t.channel, t.user_type, t.status AS ticket_status,
            (SELECT e.subject FROM emails e WHERE e.ticket_id = t.ticket_id AND e.direction = 'inbound' ORDER BY e.email_id DESC LIMIT 1) AS email_subject,
            (SELECT e.sender FROM emails e WHERE e.ticket_id = t.ticket_id AND e.direction = 'inbound' ORDER BY e.email_id DESC LIMIT 1) AS email_from,
            (SELECT LEFT(e.body_text, 1000) FROM emails e WHERE e.ticket_id = t.ticket_id AND e.direction = 'inbound' ORDER BY e.email_id DESC LIMIT 1) AS email_body
     FROM ticket_messages tm
     JOIN tickets t ON tm.ticket_id = t.ticket_id
     WHERE tm.is_draft = TRUE AND tm.draft_status = 'pending'
     ORDER BY tm.message_id DESC`
  );
  return rows;
}

async function reviewDraft(db, { messageId, action, editedText = null }) {
  v.requireOneOf(action, 'action', ['approve', 'reject']);
  const [rows] = await db.execute(
    `SELECT tm.message_id, tm.ticket_id, tm.message_text, tm.draft_status, t.channel
     FROM ticket_messages tm
     JOIN tickets t ON tm.ticket_id = t.ticket_id
     WHERE tm.message_id = ? AND tm.draft_status <> 'none'`,
    [messageId]
  );
  if (rows.length === 0) throw Object.assign(new Error('Draft not found'), { statusCode: 404 });
  const draft = rows[0];
  if (draft.draft_status !== 'pending') {
    throw Object.assign(new Error(`Draft already ${draft.draft_status}`), { statusCode: 409 });
  }
  const finalText = editedText !== null && editedText !== undefined && String(editedText).trim() !== ''
    ? v.requireString(editedText, 'editedText', { max: 20000 })
    : draft.message_text;

  if (action === 'reject') {
    await db.execute(`UPDATE ticket_messages SET draft_status = 'rejected' WHERE message_id = ?`, [messageId]);
    return { success: true, status: 'rejected' };
  }

  if (draft.channel === 'email') {
    const [emailRows] = await db.execute(
      `SELECT email_id, message_id_header, thread_id, sender, subject
       FROM emails WHERE ticket_id = ? AND direction = 'inbound' AND has_replied = FALSE
       ORDER BY email_id DESC LIMIT 1`,
      [draft.ticket_id]
    );
    if (emailRows.length === 0) throw Object.assign(new Error('This email was already answered'), { statusCode: 409 });
    const em = emailRows[0];
    const sent = await sendEmailReply(db, {
      inboundEmailId: em.email_id,
      ticketId: draft.ticket_id,
      inReplyTo: em.message_id_header,
      threadId: em.thread_id,
      recipient: em.sender,
      subject: em.subject,
      bodyText: finalText,
      draftMessageId: messageId,
    });
    if (!sent.mailStatus || !sent.mailStatus.sent) {
      throw Object.assign(new Error(`Email not sent: ${sent.mailStatus ? sent.mailStatus.reason : 'unknown error'}`), { statusCode: 502 });
    }
  }

  await db.execute(
    `UPDATE ticket_messages SET message_text = ?, masked_text = ?, is_draft = FALSE, draft_status = 'approved' WHERE message_id = ?`,
    [finalText, require('./ticketService').maskPII(finalText), messageId]
  );
  if (draft.channel !== 'email') await updateTicketStatus(db, draft.ticket_id, 'answered');

  return { success: true, status: 'approved', sentText: finalText };
}

async function saveLesson(db, { question, badAnswer = '', correctAnswer, sourceMessageId = null }) {
  const [res] = await db.execute(
    `INSERT INTO lessons (question, bad_answer, correct_answer, source_message_id, is_active)
     VALUES (?, ?, ?, ?, TRUE)`,
    [
      v.requireString(question, 'question', { max: 5000 }),
      String(badAnswer || ''),
      v.requireString(correctAnswer, 'correctAnswer', { max: 10000 }),
      sourceMessageId,
    ]
  );
  return res.insertId;
}

async function listLessons(db) {
  const [rows] = await db.execute(`SELECT * FROM lessons ORDER BY lesson_id DESC`);
  return rows;
}

async function setLessonActive(db, lessonId, isActive) {
  await db.execute(`UPDATE lessons SET is_active = ? WHERE lesson_id = ?`, [Boolean(isActive), lessonId]);
}

/** The user question that an AI answer replied to (the closest earlier user message in the same ticket). */
async function findQuestionFor(db, message) {
  const [rows] = await db.execute(
    `SELECT masked_text FROM ticket_messages
     WHERE ticket_id = ? AND sender_type = 'user' AND message_id < ?
     ORDER BY message_id DESC LIMIT 1`,
    [message.ticket_id, message.message_id]
  );
  return rows.length ? rows[0].masked_text.replace(/^Subject:.*\n\n/, '') : '';
}

/** Admin marks an AI answer Good or Bad. Bad requires the right answer and creates a lesson. */
async function markAnswer(db, { messageId, rating, correctAnswer = null }) {
  v.requireOneOf(rating, 'rating', ['good', 'bad']);
  const [rows] = await db.execute(
    `SELECT message_id, ticket_id, sender_type, masked_text FROM ticket_messages WHERE message_id = ?`,
    [messageId]
  );
  if (rows.length === 0 || rows[0].sender_type !== 'ai') throw Object.assign(new Error('AI answer not found'), { statusCode: 404 });
  const msg = rows[0];
  await db.execute(`UPDATE ticket_messages SET feedback = ? WHERE message_id = ?`, [rating, messageId]);
  if (rating === 'good') return { success: true, rating };

  const question = await findQuestionFor(db, msg);
  const lessonId = await saveLesson(db, {
    question: question || '(question not found)',
    badAnswer: msg.masked_text,
    correctAnswer,
    sourceMessageId: msg.message_id,
  });
  return { success: true, rating, lessonId, question, badAnswer: msg.masked_text };
}

/** Re-asks a question with the current lessons, rules and knowledge; returns old and new side by side. */
async function askQuestionAgain(db, { question, oldAnswer = '' }) {
  question = v.requireString(question, 'question', { max: 5000 });
  const [[lessons], knowledge, { rules }] = await Promise.all([
    db.execute(`SELECT question, correct_answer FROM lessons WHERE is_active = TRUE`),
    searchKnowledge(db, question, 4),
    getActiveRulesAndSkills(db),
  ]);

  const systemPrompt = `You are IndiaMART's AI Assistant.
IMPORTANT: Always check ADMIN LESSONS first and use the corrected answer if the question matches.
Reply in the same language as the question. Never invent suppliers, prices or phone numbers.

ADMIN LESSONS (USE FIRST):
${lessons.map((l) => `Q: ${l.question}\nCorrect Answer: ${l.correct_answer}`).join('\n\n') || 'None'}

ACTIVE RULES:
${rules.map((r) => `- ${r.rule_text}`).join('\n') || 'None'}

KNOWLEDGE BRAIN:
${knowledge.map((k) => `[Source: ${k.source_label}]\n${k.content}`).join('\n\n') || 'None'}`;

  const aiResult = await ai.callAIWithFallback(db, { messages: [{ role: 'user', content: question }], systemPrompt });
  return { question, oldAnswer, newAnswer: aiResult.text };
}

async function listEmails(db, limit = 200) {
  const lim = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const [rows] = await db.execute(
    `SELECT email_id, ticket_id, message_id_header, in_reply_to, thread_id, sender, recipient, subject,
            LEFT(body_text, 2000) AS body_text, direction, has_replied, created_at
     FROM emails ORDER BY email_id DESC LIMIT ${lim}`
  );
  return rows;
}

async function getAnalytics(db) {
  const [[unanswered]] = await db.execute(`SELECT COUNT(*) AS count FROM tickets WHERE status = 'needs_human'`);
  const [unansweredList] = await db.execute(
    `SELECT t.ticket_id, t.channel, t.user_type, t.created_at,
            (SELECT LEFT(m.masked_text, 200) FROM ticket_messages m WHERE m.ticket_id = t.ticket_id AND m.sender_type = 'user'
             ORDER BY m.message_id DESC LIMIT 1) AS question
     FROM tickets t WHERE t.status = 'needs_human' ORDER BY t.ticket_id DESC LIMIT 50`
  );
  const [[chatReqs]] = await db.execute(
    `SELECT COUNT(*) AS count FROM tickets WHERE channel = 'chat' AND user_type = 'buyer' AND requirement_id IS NOT NULL`
  );
  const [[quotes]] = await db.execute(`SELECT COUNT(*) AS count FROM requirement_matches WHERE quote_amount IS NOT NULL`);
  const [ticketsPerDay] = await db.execute(
    `SELECT DATE(created_at) AS day, COUNT(*) AS count FROM tickets GROUP BY DATE(created_at) ORDER BY day DESC LIMIT 14`
  );
  const [aiCostPerDay] = await db.execute(
    `SELECT DATE(created_at) AS day, COALESCE(SUM(cost_usd), 0) AS total_cost_usd, COALESCE(SUM(tokens_used), 0) AS total_tokens, COUNT(*) AS calls
     FROM ai_call_logs GROUP BY DATE(created_at) ORDER BY day DESC LIMIT 14`
  );
  const [aiCalls] = await db.execute(
    `SELECT log_id, ticket_id, provider, model_name, tokens_used, cost_usd, latency_ms, status, created_at
     FROM ai_call_logs ORDER BY log_id DESC LIMIT 50`
  );

  return {
    unansweredQuestions: Number(unanswered.count),
    unansweredList,
    requirementsCreatedByChat: Number(chatReqs.count),
    quotesSent: Number(quotes.count),
    ticketsPerDay,
    aiCostPerDay,
    recentAiCalls: aiCalls,
  };
}

module.exports = {
  TICKET_STATUSES,
  listTickets,
  getTicketMessages,
  setTicketStatus,
  getPendingDrafts,
  reviewDraft,
  saveLesson,
  listLessons,
  setLessonActive,
  markAnswer,
  askQuestionAgain,
  listEmails,
  getAnalytics,
};
