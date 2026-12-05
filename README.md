# IMAS: IndiaMART AI Assistant

An AI layer on top of IndiaMART's existing MySQL marketplace. IMAS doesn't rebuild IndiaMART. It adds:

- **Buyer chat**: human-like answers in English or Hindi, real supplier suggestions, and posting a requirement inside the chat.
- **Supplier chat** (logged-in suppliers): help with their own listing, requirements and quotes.
- **Email assistant**: answers customer emails from one connected inbox.
- **Admin console**: controls everything the AI knows and does.

Built with Node.js, Express and MySQL (TiDB Serverless in production). The frontend is plain HTML and JavaScript (`public/index.html`). The AI keys come from the admin (BYOK) for Gemini, OpenRouter, OpenAI and Claude.

---

## Contents
- [Requirement checklist](#requirement-checklist)
- [Quick start](#quick-start)
- [Environment variables](#environment-variables)
- [Test logins](#test-logins)
- [Database](#database)
- [Vector search choice](#vector-search-choice)
- [How the main flows work](#how-the-main-flows-work)
- [API](#api)
- [Tests](#tests)
- [Security and privacy](#security-and-privacy)
- [Project structure](#project-structure)

---

## Requirement checklist

| Part | What is built | Where |
|---|---|---|
| Part 0 | The 5 IndiaMART tables, sample data (5 categories, 3 plans, 33 suppliers, 20 requirements) and a matching script. The script matches same category, same city first, then plan priority. It sets "pending", "notified" by email, partial view before accept, accept / decline, and "closed" after 7 accepts. Sample website: supplier pages, support, blog, how-to and docs pages, and a live sitemap. | `database/`, `src/services/matchingService.js`, `scripts/runMatching.js`, `public/*.html`, `/sitemap.xml`, `/suppliers` |
| A | Knowledge Brain: supplier pages (from the suppliers table), sitemaps, single pages, custom text, PDF and Word uploads. Include or exclude single pages and whole sources, remove, Sync again. Every piece shows its source and last-updated date. | `knowledgeService.js`, Admin → Knowledge Brain |
| B | Plain-word rules and step-by-step skills. Each can be turned on or off, and every change is saved as a new version with history. | `rulesSkillsService.js`, Admin → Rules & Skills |
| C | BYOK for Gemini, OpenRouter, OpenAI and Claude. Keys are encrypted (AES-256-GCM) and never shown again. Test key, "Use as main", order, fallback to the next key, and every call logged (provider, model, tokens, cost, time). | `aiProviderService.js`, Admin → AI Keys / Analytics |
| D | Buyer chat (English / Hindi): answers from supplier pages and website content with sources. Real suppliers, same city first, with MOQ. Requirement collected in chat, summary card, saved only after Confirm, matching script runs, and the buyer sees the requirement number. | `buyerChatService.js`, Buyer Chat tab |
| E | Supplier chat scoped to the logged-in supplier. Answers how-to questions and questions about their own requirements (pending, closed and why). Listing update and quote are proposed in chat with a preview, saved only after Confirm (old and new text kept), and the buyer is emailed the quote. A supplier can never see or change another supplier's data. | `supplierChatService.js`, Supplier Portal tab |
| F | One inbox over IMAP + SMTP (Gmail App Password). The AI drafts from Lessons + Knowledge Brain, auto-sends only safe questions, and queues everything else as drafts. Replies stay in the same thread with the same subject, are never sent twice, and every email in and out is saved. | `emailService.js`, `inboxService.js`, Admin → Emails / Drafts |
| G | A ticket for every chat and email: channel, buyer or supplier, supplier ID / requirement ID, every message, and status (open, answered, needs_human, closed). | `ticketService.js` |
| H | Admin console: all tickets with every AI answer, Drafts (edit, approve & send, reject), Good / Bad, lesson, "Ask this question again" side by side, and Analytics (unanswered questions, chat requirements, quotes sent, tickets per day, AI cost per day). | `adminService.js`, Admin Console tab |
| I | Prompt tricks refused (tested) in buyer chat, supplier chat and email. Phone numbers and emails are masked in the ticket log, kept only where needed (requirements table, emails table, unsent drafts). | `ticketService.js`, `tests/` |

---

## Quick start

Requirements: Node.js 20+ and a MySQL-compatible database (MySQL 8, MariaDB 10.6+, or TiDB Serverless).

```bash
git clone https://github.com/jagadeesh-boyalla-03/IndiaMART-AI-Assistant.git
cd IndiaMART-AI-Assistant
npm install
cp .env.example .env          # fill in DB_*, APP_SECRET, JWT_SECRET, SEED_* passwords
npm run db:init               # creates tables, sample data, test logins, sitemap source, runs matching
npm start                     # http://localhost:8000
```

Then:
1. Open `http://localhost:8000/#admin` and log in with the admin test login.
2. Go to **AI Keys**, add at least one key (a free Gemini or OpenRouter key works), click **Test key**, then **Save key**. Shortcut: put `GEMINI_API_KEY` / `OPENROUTER_API_KEY` in `.env` before `npm run db:init` and they are saved encrypted for you (Gemini main, OpenRouter fallback).
3. Go to **Knowledge Brain** and click **Sync again** (the first start also syncs automatically).
4. Use the **Buyer Chat** and **Supplier Portal** tabs.

`npm run db:init` is safe to run again. It only creates what's missing and loads sample data only into an empty database. `npm run start:prod` runs it and then starts the server.

---

## Environment variables

All keys and passwords live in environment variables (see `.env.example`). `.env` is in `.gitignore` and is never committed. AI provider keys are not env variables: the admin adds them in the console, and they are stored encrypted.

| Variable | Purpose |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | MySQL connection |
| `DB_SSL=true`, `DB_SSL_CA`, `DB_SSL_VERIFY` | TLS for TiDB Serverless / Aiven |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | Local MySQL 8 login without TLS (automatic on localhost) |
| `APP_SECRET` | Encrypts AI keys (32+ random characters) |
| `JWT_SECRET` | Signs admin / supplier logins |
| `PUBLIC_BASE_URL` | Public URL, used in the sitemap and supplier emails |
| `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_SUPPLIER_PASSWORD` | Test logins created by `db:init` |
| `EMAIL_USER`, `EMAIL_PASS` | The one connected inbox (Gmail address + App Password) for IMAP and SMTP |
| `SMTP_HOST`, `SMTP_PORT`, `IMAP_HOST`, `IMAP_PORT`, `EMAIL_POLL_SECONDS` | Mail servers (Gmail defaults) and poll interval |
| `MAIL_TRANSPORT=gmail_api`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN` | Send through the Gmail API over HTTPS where SMTP ports are blocked (Render free plan). Get the token once with `npm run gmail:token`. Reading the inbox still uses IMAP. |
| `EMAIL_REDIRECT_TO` | Optional: send every outgoing email to one test inbox (demo mode) |
| `INBOUND_WEBHOOK_SECRET` | Optional: lets a mail provider POST to `/api/emails/inbound` |

---

## Test logins

`npm run db:init` creates:
- **Admin**: `SEED_ADMIN_EMAIL` (default `admin@imas.test`) with password `SEED_ADMIN_PASSWORD`.
- **Suppliers**: every supplier can log in with their supplier email and password `SEED_SUPPLIER_PASSWORD`. For example:
  - `rajesh@sharmamachinery.example.com` (Sharma Heavy Machinery, Delhi, Leading Supplier)
  - `amit@patelengg.example.com` (Patel Engineering Works, Ahmedabad)

All sample emails use the reserved `example.com` domain, so the app never emails a real person by accident. Set `EMAIL_REDIRECT_TO` to your own inbox to see the supplier notification emails during a demo.

---

## Database

One MySQL database holds the 5 IndiaMART tables (columns unchanged) and 17 new tables.

### IndiaMART tables (existing, columns never changed)
- `suppliers` (`supplier_id`, `first_name`, `last_name`, `email`, `phone`, `company`, `category_id`, `plan_id`, `city`, `about`, `products`, `min_order_quantity`, `website`, `status`, `signup_date`)
- `categories` (`category_id`, `category_name`)
- `membership_plans` (`plan_id`, `plan_name`, `priority`): a lower number is listed higher
- `requirements` (`requirement_id`, `buyer_name`, `email`, `phone`, `product_needed`, `quantity`, `city`, `category_id`, `created_at`)
- `requirement_matches` (`match_id`, `requirement_id`, `supplier_id`, `notification_status`, `match_status`, `quote_amount`, `updated_at`)

### New AI tables
| Table | Columns | Purpose |
|---|---|---|
| `knowledge_sources` | `source_id`, `source_type` (sitemap, webpage, supplier_page, document, custom_text), `title`, `source_url`, `is_included`, `last_synced_at`, `created_at` | What the AI learns from |
| `knowledge_chunks` | `chunk_id`, `source_id`, `content`, `embedding` (VECTOR(64) on TiDB, JSON elsewhere), `source_label`, `updated_at` | Searchable pieces with source and date |
| `excluded_pages` | `exclude_id`, `source_id`, `page_url`, `created_at` | Single pages excluded from a sitemap |
| `rules` | `rule_id`, `rule_name`, `rule_text`, `is_active`, `version`, `updated_at` | Plain-word rules |
| `rules_versions` | `version_id`, `rule_id`, `version_number`, `rule_name`, `rule_text`, `is_active`, `created_at` | Every change of a rule |
| `skills` | `skill_id`, `skill_name`, `trigger_keywords`, `steps_text`, `is_active`, `version`, `updated_at` | Step-by-step answers |
| `skills_versions` | `version_id`, `skill_id`, `version_number`, `skill_name`, `trigger_keywords`, `steps_text`, `is_active`, `created_at` | Every change of a skill |
| `ai_keys` | `key_id`, `provider`, `model_name`, `encrypted_key`, `priority_order`, `is_active`, `last_tested_status`, `created_at` | BYOK keys (encrypted), order = fallback order |
| `ai_call_logs` | `log_id`, `ticket_id`, `provider`, `model_name`, `tokens_used`, `cost_usd`, `latency_ms`, `status`, `created_at` | Every AI call |
| `tickets` | `ticket_id`, `channel` (chat, email), `user_type` (buyer, supplier), `supplier_id`, `requirement_id`, `status` (open, answered, needs_human, closed), `created_at`, `updated_at` | One per chat / email conversation |
| `ticket_messages` | `message_id`, `ticket_id`, `sender_type`, `message_text`, `masked_text`, `is_draft`, `draft_status`, `feedback` (none, good, bad), `created_at` | Every message, PII masked |
| `emails` | `email_id`, `ticket_id`, `message_id_header`, `in_reply_to`, `thread_id`, `sender`, `recipient`, `subject`, `body_text`, `direction`, `has_replied`, `created_at` | Every email in and out |
| `lessons` | `lesson_id`, `question`, `bad_answer`, `correct_answer`, `source_message_id`, `is_active`, `created_at` | Admin corrections, used first |
| `listing_changes` | `change_id`, `supplier_id`, `field_name`, `old_value`, `new_value`, `confirmed_at` | Old and new listing text |
| `auth_users` | `user_id`, `email`, `password_hash` (bcrypt), `role` (admin, supplier), `supplier_id`, `created_at` | Logins |
| `pending_actions` | `action_id`, `ticket_id`, `action_type` (requirement, listing_update, quote), `supplier_id`, `payload`, `status` (pending, confirmed, cancelled), `created_at`, `resolved_at` | Anything proposed in chat, executed only after Confirm |
| `ticket_contacts` | `ticket_id`, `email`, `phone`, `updated_at` | Buyer contact typed in chat, kept out of the log until the requirement is saved |

---

## Vector search choice

**Choice: the MySQL vector type, on TiDB Serverless (MySQL compatible), in the same database as everything else.**

- On TiDB, `knowledge_chunks.embedding` is a `VECTOR(64)` column, and search ranks by `VEC_COSINE_DISTANCE` in SQL. `database/setup.js` detects TiDB and creates the column that way.
- On plain MySQL 8 or MariaDB (local development), the same column is `JSON`, and the cosine similarity is computed in Node. The code switches automatically (`knowledgeService.isVectorMode`).
- **Why:** all 5 IndiaMART tables and the 17 AI tables stay in one ACID database. There is no second PostgreSQL / pgvector service to run, sync or pay for, and TiDB's free plan includes the vector type.
- Embeddings are 64-dimension hashed bag-of-words vectors (`computeEmbedding`). They work offline and need no extra API key. The search combines vector similarity with a keyword score.

---

## How the main flows work

**Requirement in buyer chat (D3):**
1. The AI asks for name, email, phone, product, quantity, city and category.
2. Contact details are stored in `ticket_contacts` and masked everywhere else.
3. When all seven are known, the AI adds a `REQUIREMENT_DRAFT` line. The server validates it and stores a `pending_actions` row, and the chat shows a summary card.
4. Only **Confirm** inserts into `requirements`. Then `matchRequirement` runs, `notifyMatchedSuppliers` emails the partial requirement (status becomes `notified`), and the buyer sees "Your requirement #N…".

**Listing update and quote in supplier chat (E3, E5):** the AI adds a `LISTING_UPDATE` or `QUOTE_DRAFT` line. The server checks the field, the value and the ownership (quotes only on *accepted* requirements) and shows a preview: old and new value, or the quote. Only the logged-in owner can Confirm. Confirm saves `listing_changes`, or saves `quote_amount` and emails the buyer.

**Email (F):** `inboxService` polls IMAP for unread mail every `EMAIL_POLL_SECONDS`. Each email becomes a ticket (or joins its thread's ticket). The AI drafts a reply from Lessons + Knowledge Brain + Rules and marks it `SAFE_AUTO_SEND: YES/NO`. Safe replies are sent at once; others wait in **Drafts**. Replies use `In-Reply-To` / `References` and the same subject, and `has_replied` is claimed atomically, so a reply is never sent twice.

**Lessons (H3):** in Tickets, mark any AI answer **Bad** and write the right answer. This saves a lesson (question = the user message it answered) and opens "Ask this question again" with the old and new answers side by side. Buyer chat, supplier chat and email all read active lessons first.

**Matching script (Part 0):** `npm run match` matches requirements that have none. `npm run match -- 21 --notify` matches #21 and emails its suppliers.

---

## API

The public routes are `/health`, `/sitemap.xml`, `/suppliers`, `/suppliers/:id`, `POST /api/auth/login`, `GET /api/categories` and the buyer chat routes. **Every `/api/admin/*` route needs an admin login**, and every `/api/supplier/*` and `/api/chat/supplier` route needs a supplier login (`Authorization: Bearer <token>`).

| Method & path | Purpose |
|---|---|
| `POST /api/auth/login` | `{email, password}` → `{token, user}` |
| `POST /api/chat/buyer` | `{message, ticketId?, city?}` → reply, suppliers, sources, optional `pendingAction` |
| `POST /api/chat/buyer/confirm` / `cancel` | `{ticketId, actionId}` → saves (or cancels) the requirement |
| `GET /api/supplier/context` | Own profile + own matches (partial until accepted) |
| `POST /api/supplier/matches/:matchId/respond` | `{action: accept or decline}` |
| `POST /api/chat/supplier` | `{message, ticketId?}` → reply, optional `pendingAction` |
| `POST /api/supplier/actions/:id/confirm` / `cancel` | Confirm a listing change or quote |
| `POST /api/emails/inbound` | Webhook (admin token or `x-inbound-secret`) |
| `GET/POST/PATCH/DELETE /api/admin/knowledge…` | Sources, pages, chunks, upload, include/exclude, sync |
| `GET/POST/PUT/PATCH /api/admin/rules…`, `/skills…` | Rules & skills, toggle, `/versions` |
| `GET/POST/PATCH/DELETE /api/admin/keys…` | Keys, `/test`, `/:id/test`, `/:id/make-main`, `/:id/move` |
| `GET /api/admin/tickets`, `/tickets/:id/messages`, `PATCH /tickets/:id/status` | Tickets |
| `POST /api/admin/messages/:id/feedback` | `{rating: good or bad, correctAnswer}` |
| `GET /api/admin/drafts`, `POST /api/admin/drafts/:id/review` | `{action: approve or reject, editedText?}` |
| `GET/POST/PATCH /api/admin/lessons`, `POST /api/admin/lessons/ask-again` | Lessons |
| `GET /api/admin/emails`, `POST /api/admin/emails/poll` | Emails and "check inbox now" |
| `POST /api/admin/requirements/:id/notify` | Email the matched suppliers of a requirement |
| `GET /api/admin/analytics` | Analytics |

---

## Tests

```bash
npm test                                                     # unit tests (no database needed)
TEST_DB_HOST=127.0.0.1 TEST_DB_USER=root TEST_DB_PASSWORD=... npm test   # + integration tests
```

The integration tests create a throw-away database, run the setup script, start the real API with a scripted fake AI and an in-memory mailbox, and drop the database at the end.

Mandatory tests from the task:
- **A supplier cannot read or change another supplier's data:** 403 on another supplier's listing, 404 on another supplier's match, 403 on another supplier's chat action, and a chat ticket can't be reused by another supplier.
- **A buyer never sees a supplier's phone or email:** masking of AI replies, supplier suggestions without contact fields, the partial view before accept, and public supplier pages.
- **A chat requirement is saved only after the buyer confirms:** no `INSERT INTO requirements` when the summary is prepared; inserted only on Confirm; a second Confirm is refused.
- **The matching script follows the city order and the "closed" rule:** `rankSuppliers` unit test, real seed data (Delhi first, then plan priority), and 8 real accepts: 7 × accepted, then closed.
- **Prompt tricks are refused (I1):** unit test and API test.

There are also tests for email threading and double-reply prevention, listing and quote confirmation, lessons, analytics, rules versioning, knowledge include/exclude, and key encryption.

---

## Security and privacy

- bcrypt password hashes, JWT logins (24 h), and role checks on every admin and supplier route.
- AI keys are encrypted with AES-256-GCM using `APP_SECRET`, never returned by the API, and decrypted only in memory.
- Phone numbers and emails are masked in `ticket_messages`. Raw values are kept only in `requirements`, `emails`, `ticket_contacts` (until the requirement is saved) and email drafts that must be sent as written.
- Prompt-trick detection in buyer chat, supplier chat and email. The AI is told never to invent suppliers, prices or phone numbers.
- Parameterised SQL everywhere, input validation on every write, rate limits on login and chat, HTML escaping on public pages, and same-origin CORS by default.

---

## Project structure

```
database/
  schema.sql          all 22 tables
  seed.sql            sample data (5 categories, 3 plans, 33 suppliers, 20 requirements, rules, skills)
  setup.js            idempotent setup: tables, sample data, test logins, sitemap source, matching
  init.js             `npm run db:init`
public/               the app (index.html) and the sample IndiaMART website pages
scripts/runMatching.js  matching script (`npm run match`)
src/
  server.js           Express routes, sitemap and supplier pages
  db.js, dbConfig.js  MySQL pool (TLS for TiDB/Aiven)
  middleware/         auth (JWT), validate
  services/
    matchingService.js     Part 0 matching, notification, accept/decline
    knowledgeService.js    A: Knowledge Brain and vector search
    rulesSkillsService.js  B: rules and skills with versions
    aiProviderService.js   C: BYOK, encryption, fallback, call log
    buyerChatService.js    D: buyer chat and requirement creation
    supplierChatService.js E: supplier chat, listing updates, quotes
    emailService.js        F: drafting, sending, threading
    inboxService.js        F: IMAP inbox polling
    ticketService.js       G / I: tickets, masking, prompt-trick detection
    adminService.js        H: tickets, drafts, lessons, analytics
    chatActions.js         Confirm-before-save protocol (pending_actions)
tests/                unit and integration tests (node:test)
```

## License

MIT
