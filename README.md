# IMAS - IndiaMART AI Assistant

AI-powered chat system for IndiaMART: buyers get intelligent answers and create requirements, suppliers manage listings and quotes, admins control everything.

## Features

- 🤖 **AI Chat** (Buyer/Supplier) - Answers from knowledge base, creates requirements
- 📚 **Knowledge Brain** - Admin uploads docs, includes/excludes pages, tracks sources
- 🎯 **Smart Matching** - Matches requirements to suppliers (same city first, by plan priority)
- 💬 **Email Assistant** - Auto-drafts customer replies, keeps threads
- 📊 **Admin Console** - View tickets, approve replies, analytics dashboard
- 🔐 **Security** - Prompt injection prevention, data privacy, supplier isolation
- 🔄 **Multi-AI** - Switch between Gemini, OpenAI, Claude, OpenRouter

## Stack

- Node.js + Express, MySQL, React
- Gemini/OpenAI/Claude APIs
- Gmail/IMAP integration
- Vercel + Railway

## Quick Start

```bash
git clone https://github.com/yourusername/imas.git
npm install
mysql -u root -p < database/schema.sql
cp .env.example .env  # Add database, AI keys, Gmail
npm run dev
```

## Database

- **5 IndiaMART Tables**: suppliers, categories, plans, requirements, matches
- **9 AI Tables**: knowledge, rules, skills, keys, tickets, emails, lessons
- **Sample Data**: 30 suppliers, 20 requirements, 5 categories

## Tests

```bash
npm test
```

✅ Supplier isolation  
✅ Email/phone privacy  
✅ Requirement confirmation flow  
✅ Matching logic (city + priority)  
✅ Prompt injection prevention

## Timeline

- **Stage 1** (3 Dec): Knowledge Brain, Chat, Tickets
- **Stage 2** (7 Dec): Supplier Chat, Email, Admin, Safety

## Deliverables

✅ 30 suppliers + 20 requirements  
✅ Knowledge Brain (upload docs, include/exclude)  
✅ Rules & Skills (admin-defined)  
✅ 4 AI providers (switchable, encrypted)  
✅ Buyer chat (creates requirements, suggests suppliers)  
✅ Supplier chat (edit listings, send quotes)  
✅ Email assistant (drafts, auto-send)  
✅ Tickets (chat/email tracking)  
✅ Admin console (view, approve, analytics)  
✅ Safety (no prompt injection, data privacy)

## Key Points

- Requirements saved ONLY after buyer confirms
- Suppliers in same city rank first
- Requirement closes after 7 accepts
- Bad answers corrected for future learning
- Responds in English or Hindi
- Never invents suppliers/prices/phone numbers

## Admin API

```
POST /api/admin/knowledge  - Upload documents
POST /api/admin/rules      - Create rules
POST /api/admin/keys       - Add AI keys
GET  /api/admin/tickets    - View all tickets
POST /api/admin/approve    - Approve draft reply
POST /api/admin/analytics  - Get dashboard data
```

## Buyer API

```
POST /api/chat/buyer       - Send message, get answer
POST /api/requirements     - Create requirement
GET  /api/suppliers        - See matched suppliers
```

## Supplier API

```
POST /api/chat/supplier    - Supplier questions
PUT  /api/supplier/listing - Update profile
POST /api/supplier/quote   - Send quote
GET  /api/supplier/matches - View pending requirements
```

## Security

- Encrypted AI keys
- Prompt injection tests pass
- Phone/emails hidden in logs
- Supplier A cannot see Supplier B data
- SQL injection prevention

## License

MIT

---

**Status**: Ready to Build  
**Last Updated**: 2 Dec 2026
