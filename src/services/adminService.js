/**
 * Module H: Admin Console Service
 * - Drafts queue: edit, approve & send, or reject.
 * - Good/Bad feedback: saves Bad answers as `lessons`; "Ask this question again" compares old vs. new.
 * - Analytics: unanswered questions, chat requirements, quotes sent, tickets/day, AI cost/day.
 */

const { callAIWithFallback } = require('./aiProviderService');
const { sendEmailReply } = require('./emailService');

async function getPendingDrafts(db) {
  const [rows] = await db.execute(
    `SELECT tm.message_id, tm.ticket_id, tm.message_text, tm.created_at,
            t.channel, t.user_type, t.status AS ticket_status
     FROM ticket_messages tm
     JOIN tickets t ON tm.ticket_id = t.ticket_id
     WHERE tm.is_draft = TRUE AND tm.draft_status = 'pending'
     ORDER BY tm.message_id DESC`
  );
  return rows;
}

async function reviewDraft(db, { messageId, action, editedText = null }) {
  const [rows] = await db.execute(
    `SELECT tm.message_id, tm.ticket_id, tm.message_text, t.channel
     FROM ticket_messages tm
     JOIN tickets t ON tm.ticket_id = t.ticket_id
     WHERE tm.message_id = ?`,
    [messageId]
  );
  if (rows.length === 0) throw new Error('Draft not found');

  const draft = rows[0];
  const finalText = editedText !== null ? editedText : draft.message_text;

  if (action === 'reject') {
    await db.execute(
      `UPDATE ticket_messages SET draft_status = 'rejected' WHERE message_id = ?`,
      [messageId]
    );
    return { success: true, status: 'rejected' };
  }

  if (action === 'approve') {
    await db.execute(
      `UPDATE ticket_messages SET message_text = ?, is_draft = FALSE, draft_status = 'approved' WHERE message_id = ?`,
      [finalText, messageId]
    );

    if (draft.channel === 'email') {
      const [emailRows] = await db.execute(
        `SELECT email_id, message_id_header, thread_id, sender, recipient, subject
         FROM emails WHERE ticket_id = ? AND direction = 'inbound' LIMIT 1`,
        [draft.ticket_id]
      );
      if (emailRows.length > 0) {
        const em = emailRows[0];
        await sendEmailReply(db, {
          inboundEmailId: em.email_id,
          ticketId: draft.ticket_id,
          inReplyTo: em.message_id_header,
          threadId: em.thread_id,
          sender: em.recipient,
          recipient: em.sender,
          subject: em.subject,
          bodyText: finalText,
        });
      }
    }

    return { success: true, status: 'approved', sentText: finalText };
  }

  throw new Error(`Invalid action: ${action}`);
}

async function saveLesson(db, { question, badAnswer, correctAnswer }) {
  const [res] = await db.execute(
    `INSERT INTO lessons (question, bad_answer, correct_answer, is_active)
     VALUES (?, ?, ?, TRUE)`,
    [question, badAnswer, correctAnswer]
  );
  return res.insertId;
}

async function askQuestionAgain(db, { question, oldAnswer }) {
  const [lessons] = await db.execute(
    `SELECT question, correct_answer FROM lessons WHERE is_active = TRUE`
  );

  const lessonsText = lessons
    .map((l) => `Q: ${l.question}\nCorrect Answer: ${l.correct_answer}`)
    .join('\n\n');

  const systemPrompt = `You are IndiaMART's AI Assistant.
IMPORTANT: Always check ADMIN LESSONS first and use the exact corrected answer if the question matches.

ADMIN LESSONS:
${lessonsText || 'None'}`;

  const aiResult = await callAIWithFallback(db, {
    messages: [{ role: 'user', content: question }],
    systemPrompt,
  });

  return {
    question,
    oldAnswer,
    newAnswer: aiResult.text,
  };
}

async function getAnalytics(db) {
  const [[unanswered]] = await db.execute(
    `SELECT COUNT(*) AS count FROM tickets WHERE status = 'needs_human'`
  );
  const [[chatReqs]] = await db.execute(
    `SELECT COUNT(*) AS count FROM tickets WHERE channel = 'chat' AND requirement_id IS NOT NULL`
  );
  const [[quotes]] = await db.execute(
    `SELECT COUNT(*) AS count FROM requirement_matches WHERE quote_amount IS NOT NULL`
  );
  const [ticketsPerDay] = await db.execute(
    `SELECT DATE(created_at) AS day, COUNT(*) AS count FROM tickets GROUP BY DATE(created_at) ORDER BY day DESC LIMIT 14`
  );
  const [aiCostPerDay] = await db.execute(
    `SELECT DATE(created_at) AS day, SUM(cost_usd) AS total_cost_usd, SUM(tokens_used) AS total_tokens
     FROM ai_call_logs GROUP BY DATE(created_at) ORDER BY day DESC LIMIT 14`
  );

  return {
    unansweredQuestions: unanswered.count,
    requirementsCreatedByChat: chatReqs.count,
    quotesSent: quotes.count,
    ticketsPerDay,
    aiCostPerDay,
  };
}

module.exports = {
  getPendingDrafts,
  reviewDraft,
  saveLesson,
  askQuestionAgain,
  getAnalytics,
};
