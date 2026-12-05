-- IndiaMART AI Assistant (IMAS) - Database Schema
-- 5 existing IndiaMART tables + 17 new AI layer tables, all in ONE MySQL database.
-- The database itself is created by `npm run db:init` (database/setup.js) using DB_NAME,
-- so this file works on TiDB Serverless, Aiven, Railway and local MySQL alike.
-- On TiDB, setup.js swaps `embedding JSON` for `embedding VECTOR(64)` before running this file.

-- PART 0: EXISTING INDIAMART TABLES (DO NOT MODIFY COLUMNS)

-- 1. categories
CREATE TABLE IF NOT EXISTS categories (
    category_id INT AUTO_INCREMENT PRIMARY KEY,
    category_name VARCHAR(150) NOT NULL
);

-- 2. membership_plans
CREATE TABLE IF NOT EXISTS membership_plans (
    plan_id INT AUTO_INCREMENT PRIMARY KEY,
    plan_name VARCHAR(100) NOT NULL,
    priority INT NOT NULL COMMENT 'Lower number = higher listing priority'
);

-- 3. suppliers (supplier_id must be first column)
CREATE TABLE IF NOT EXISTS suppliers (
    supplier_id INT AUTO_INCREMENT PRIMARY KEY,
    first_name VARCHAR(100) NOT NULL,
    last_name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL UNIQUE,
    phone VARCHAR(20) NOT NULL,
    company VARCHAR(255) NOT NULL,
    category_id INT NOT NULL,
    plan_id INT NOT NULL,
    city VARCHAR(100) NOT NULL,
    about TEXT,
    products TEXT,
    min_order_quantity INT DEFAULT 1,
    website VARCHAR(255),
    status ENUM('active', 'inactive') DEFAULT 'active',
    signup_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (category_id) REFERENCES categories(category_id),
    FOREIGN KEY (plan_id) REFERENCES membership_plans(plan_id)
);

-- 4. requirements (requirement_id must be first column)
CREATE TABLE IF NOT EXISTS requirements (
    requirement_id INT AUTO_INCREMENT PRIMARY KEY,
    buyer_name VARCHAR(150) NOT NULL,
    email VARCHAR(255) NOT NULL,
    phone VARCHAR(20) NOT NULL,
    product_needed VARCHAR(255) NOT NULL,
    quantity INT NOT NULL,
    city VARCHAR(100) NOT NULL,
    category_id INT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (category_id) REFERENCES categories(category_id)
);

-- 5. requirement_matches
CREATE TABLE IF NOT EXISTS requirement_matches (
    match_id INT AUTO_INCREMENT PRIMARY KEY,
    requirement_id INT NOT NULL,
    supplier_id INT NOT NULL,
    notification_status VARCHAR(50) DEFAULT '',
    match_status ENUM('pending', 'notified', 'accepted', 'declined', 'closed') DEFAULT 'pending',
    quote_amount DECIMAL(12, 2) NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (requirement_id) REFERENCES requirements(requirement_id),
    FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id)
);

-- NEW AI LAYER TABLES

-- 6. knowledge_sources
CREATE TABLE IF NOT EXISTS knowledge_sources (
    source_id INT AUTO_INCREMENT PRIMARY KEY,
    source_type ENUM('sitemap', 'webpage', 'supplier_page', 'document', 'custom_text') NOT NULL,
    title VARCHAR(255) NOT NULL,
    source_url VARCHAR(1000) NULL,
    is_included BOOLEAN DEFAULT TRUE,
    last_synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 7. knowledge_chunks
CREATE TABLE IF NOT EXISTS knowledge_chunks (
    chunk_id INT AUTO_INCREMENT PRIMARY KEY,
    source_id INT NOT NULL,
    content TEXT NOT NULL,
    embedding JSON NULL,
    source_label VARCHAR(255) NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (source_id) REFERENCES knowledge_sources(source_id) ON DELETE CASCADE
);

-- 8. rules
CREATE TABLE IF NOT EXISTS rules (
    rule_id INT AUTO_INCREMENT PRIMARY KEY,
    rule_name VARCHAR(150) NOT NULL,
    rule_text TEXT NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    version INT DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- 9. skills
CREATE TABLE IF NOT EXISTS skills (
    skill_id INT AUTO_INCREMENT PRIMARY KEY,
    skill_name VARCHAR(150) NOT NULL,
    trigger_keywords TEXT NOT NULL,
    steps_text TEXT NOT NULL,
    is_active BOOLEAN DEFAULT TRUE,
    version INT DEFAULT 1,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- 10. ai_keys
CREATE TABLE IF NOT EXISTS ai_keys (
    key_id INT AUTO_INCREMENT PRIMARY KEY,
    provider ENUM('gemini', 'openrouter', 'groq', 'openai', 'claude') NOT NULL,
    model_name VARCHAR(100) NOT NULL,
    encrypted_key TEXT NOT NULL,
    priority_order INT NOT NULL DEFAULT 1,
    is_active BOOLEAN DEFAULT TRUE,
    last_tested_status ENUM('untested', 'valid', 'invalid') DEFAULT 'untested',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 11. tickets
CREATE TABLE IF NOT EXISTS tickets (
    ticket_id INT AUTO_INCREMENT PRIMARY KEY,
    channel ENUM('chat', 'email') NOT NULL,
    user_type ENUM('buyer', 'supplier') NOT NULL,
    supplier_id INT NULL,
    requirement_id INT NULL,
    status ENUM('open', 'answered', 'needs_human', 'closed') DEFAULT 'open',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id),
    FOREIGN KEY (requirement_id) REFERENCES requirements(requirement_id)
);

-- 12. ai_call_logs
CREATE TABLE IF NOT EXISTS ai_call_logs (
    log_id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NULL,
    provider VARCHAR(50) NOT NULL,
    model_name VARCHAR(100) NOT NULL,
    tokens_used INT DEFAULT 0,
    cost_usd DECIMAL(10, 6) DEFAULT 0.000000,
    latency_ms INT DEFAULT 0,
    status ENUM('success', 'fallback_triggered', 'failed') NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (ticket_id) REFERENCES tickets(ticket_id)
);

-- 13. ticket_messages
CREATE TABLE IF NOT EXISTS ticket_messages (
    message_id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NOT NULL,
    sender_type ENUM('user', 'ai', 'admin', 'system') NOT NULL,
    message_text LONGTEXT NOT NULL,
    masked_text LONGTEXT NULL,
    is_draft BOOLEAN DEFAULT FALSE,
    draft_status ENUM('none', 'pending', 'approved', 'rejected') DEFAULT 'none',
    feedback ENUM('none', 'good', 'bad') DEFAULT 'none' COMMENT 'Admin Good/Bad mark on AI answers',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (ticket_id) REFERENCES tickets(ticket_id) ON DELETE CASCADE
);

-- 14. emails
CREATE TABLE IF NOT EXISTS emails (
    email_id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NULL COMMENT 'NULL for system emails such as supplier match notifications',
    message_id_header VARCHAR(255) NOT NULL UNIQUE,
    in_reply_to VARCHAR(255) NULL,
    thread_id VARCHAR(255) NOT NULL,
    gmail_thread_id VARCHAR(32) NULL COMMENT 'Gmail conversation id (hex of X-GM-THRID), used by the Gmail API to file replies in the same thread',
    sender VARCHAR(255) NOT NULL,
    recipient VARCHAR(255) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    body_text LONGTEXT NOT NULL,
    direction ENUM('inbound', 'outbound') NOT NULL,
    has_replied BOOLEAN DEFAULT FALSE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (ticket_id) REFERENCES tickets(ticket_id) ON DELETE CASCADE
);

-- 15. lessons
CREATE TABLE IF NOT EXISTS lessons (
    lesson_id INT AUTO_INCREMENT PRIMARY KEY,
    question TEXT NOT NULL,
    bad_answer TEXT NOT NULL,
    correct_answer TEXT NOT NULL,
    source_message_id INT NULL COMMENT 'ticket_messages.message_id that was marked Bad',
    is_active BOOLEAN DEFAULT TRUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- 16. listing_changes
CREATE TABLE IF NOT EXISTS listing_changes (
    change_id INT AUTO_INCREMENT PRIMARY KEY,
    supplier_id INT NOT NULL,
    field_name VARCHAR(50) NOT NULL,
    old_value TEXT NULL,
    new_value TEXT NOT NULL,
    confirmed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id)
);

-- 17. auth_users (Admin & Supplier login accounts)
CREATE TABLE IF NOT EXISTS auth_users (
    user_id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('admin', 'supplier') NOT NULL,
    supplier_id INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id)
);

-- 18. rules_versions
CREATE TABLE IF NOT EXISTS rules_versions (
    version_id INT AUTO_INCREMENT PRIMARY KEY,
    rule_id INT NOT NULL,
    version_number INT NOT NULL,
    rule_name VARCHAR(150) NOT NULL,
    rule_text TEXT NOT NULL,
    is_active BOOLEAN NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (rule_id) REFERENCES rules(rule_id) ON DELETE CASCADE
);

-- 19. skills_versions
CREATE TABLE IF NOT EXISTS skills_versions (
    version_id INT AUTO_INCREMENT PRIMARY KEY,
    skill_id INT NOT NULL,
    version_number INT NOT NULL,
    skill_name VARCHAR(150) NOT NULL,
    trigger_keywords TEXT NOT NULL,
    steps_text TEXT NOT NULL,
    is_active BOOLEAN NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (skill_id) REFERENCES skills(skill_id) ON DELETE CASCADE
);

-- 20. excluded_pages (persists individual page exclusions across sitemap resyncs)
CREATE TABLE IF NOT EXISTS excluded_pages (
    exclude_id INT AUTO_INCREMENT PRIMARY KEY,
    source_id INT NULL,
    page_url VARCHAR(2048) NOT NULL,
    -- SHA-256 of page_url. A UNIQUE index directly on a long URL is over MySQL's 3072-byte index limit
    -- (1000 utf8mb4 characters = 4000 bytes), so uniqueness is enforced on this 64-character hash.
    page_hash CHAR(64) NOT NULL UNIQUE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (source_id) REFERENCES knowledge_sources(source_id) ON DELETE CASCADE
);

-- 21. pending_actions (anything the AI proposes in chat is stored here and only executed after Confirm)
CREATE TABLE IF NOT EXISTS pending_actions (
    action_id INT AUTO_INCREMENT PRIMARY KEY,
    ticket_id INT NOT NULL,
    action_type ENUM('requirement', 'listing_update', 'quote') NOT NULL,
    supplier_id INT NULL COMMENT 'Owner of a supplier action; NULL for buyer requirements',
    payload JSON NOT NULL,
    status ENUM('pending', 'confirmed', 'cancelled') DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_at DATETIME NULL,
    FOREIGN KEY (ticket_id) REFERENCES tickets(ticket_id) ON DELETE CASCADE,
    FOREIGN KEY (supplier_id) REFERENCES suppliers(supplier_id)
);

-- 22. ticket_contacts (buyer email/phone typed in chat; kept out of the message log, used only to save the requirement)
CREATE TABLE IF NOT EXISTS ticket_contacts (
    ticket_id INT PRIMARY KEY,
    email VARCHAR(255) NULL,
    phone VARCHAR(20) NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    FOREIGN KEY (ticket_id) REFERENCES tickets(ticket_id) ON DELETE CASCADE
);
