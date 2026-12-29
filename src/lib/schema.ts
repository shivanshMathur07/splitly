// Postgres schema, as an ordered list of migrations. Each runs once (tracked in
// schema_migrations) the first time a process touches the database.
// Timestamps are stored as UTC text "YYYY-MM-DD HH:MM:SS" (same format the SQLite
// version used), so string comparisons and the UI's date parsing keep working.
// Emails are always stored lower-cased by the app.
import { categoryCatalogSql } from "./categories";

export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "initial schema",
    sql: `
CREATE OR REPLACE FUNCTION utc_now() RETURNS text LANGUAGE sql STABLE AS
  $$ SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') $$;

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  default_currency TEXT NOT NULL DEFAULT 'INR',
  joined_at TEXT,                      -- NULL until the person signs in (invited placeholder)
  created_at TEXT NOT NULL DEFAULT utc_now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,                 -- sha256 of the cookie value
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT utc_now(),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  next_path TEXT,
  created_at TEXT NOT NULL DEFAULT utc_now(),
  expires_at TEXT NOT NULL,
  used_at TEXT
);

CREATE TABLE IF NOT EXISTS friendships (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  friend_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT utc_now(),
  PRIMARY KEY (user_id, friend_id)
);

CREATE TABLE IF NOT EXISTS groups (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'other',
  default_currency TEXT NOT NULL DEFAULT 'INR',
  simplify_debts INTEGER NOT NULL DEFAULT 1,
  invite_token TEXT NOT NULL UNIQUE,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT utc_now()
);

CREATE TABLE IF NOT EXISTS group_members (
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at TEXT NOT NULL DEFAULT utc_now(),
  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY,
  parent_id INTEGER REFERENCES categories(id),
  name TEXT NOT NULL,
  icon TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#64748b'
);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  group_id INTEGER REFERENCES groups(id) ON DELETE CASCADE,   -- NULL = friend-to-friend expense
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  date TEXT NOT NULL,                  -- YYYY-MM-DD
  category_id INTEGER REFERENCES categories(id),
  notes TEXT,
  is_payment INTEGER NOT NULL DEFAULT 0,
  split_type TEXT NOT NULL DEFAULT 'equal',
  split_meta TEXT,                     -- JSON of the inputs used, for editing
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT utc_now(),
  updated_at TEXT NOT NULL DEFAULT utc_now(),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_expenses_group ON expenses(group_id, date);

CREATE TABLE IF NOT EXISTS expense_shares (
  expense_id INTEGER NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  paid_cents INTEGER NOT NULL DEFAULT 0,
  owed_cents INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (expense_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_shares_user ON expense_shares(user_id);

CREATE TABLE IF NOT EXISTS activities (
  id SERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  actor_id INTEGER REFERENCES users(id),
  group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
  expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT utc_now()
);

CREATE TABLE IF NOT EXISTS activity_users (
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (activity_id, user_id)
);

CREATE TABLE IF NOT EXISTS dev_mailbox (
  id SERIAL PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL,
  html_body TEXT,
  created_at TEXT NOT NULL DEFAULT utc_now()
);
`,
  },
  {
    version: 2,
    name: "rate limits",
    sql: `
CREATE TABLE IF NOT EXISTS rate_events (
  id BIGSERIAL PRIMARY KEY,
  bucket TEXT NOT NULL,                -- e.g. "login:email", "login:ip"
  key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rate_events ON rate_events(bucket, key, created_at);
CREATE INDEX IF NOT EXISTS idx_login_tokens_email ON login_tokens(email, created_at);
`,
  },
  {
    // Additive only (nullable columns, no rewrites), so a deployment that doesn't know
    // about these columns keeps working against the same database.
    version: 3,
    name: "upi payments",
    sql: `
ALTER TABLE users ADD COLUMN IF NOT EXISTS upi_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS upi_name TEXT;
ALTER TABLE expenses ADD COLUMN IF NOT EXISTS payment_method TEXT;
`,
  },
  {
    // Additive: shareable group links now expire 7 days after they're created or reset.
    // Existing links get a fresh 7 days from the moment this runs.
    version: 4,
    name: "group invite link expiry",
    sql: `
ALTER TABLE groups ADD COLUMN IF NOT EXISTS invite_expires_at TEXT;
UPDATE groups SET invite_expires_at = to_char((now() AT TIME ZONE 'UTC') + interval '7 days', 'YYYY-MM-DD HH24:MI:SS')
  WHERE invite_expires_at IS NULL;
`,
  },
  {
    // Additive: indexes for lookups that previously scanned (primary keys lead with the other column).
    version: 5,
    name: "performance indexes",
    sql: `
CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);
CREATE INDEX IF NOT EXISTS idx_activity_users_user ON activity_users(user_id, activity_id);
CREATE INDEX IF NOT EXISTS idx_activities_group ON activities(group_id, id);
`,
  },
  {
    // Additive only, so the previous deployment keeps working against the same database:
    //  - a new table for personal (non-group) expenses that old code never reads,
    //  - new categories (INSERT … ON CONFLICT DO NOTHING) and a re-parenting of 6 original subcategories.
    //    Category ids and names never change, so existing expenses stay valid.
    version: 6,
    name: "personal expenses + richer categories",
    sql: `
CREATE TABLE IF NOT EXISTS personal_expenses (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  date TEXT NOT NULL,                  -- YYYY-MM-DD (IST calendar date)
  category_id INTEGER REFERENCES categories(id),
  notes TEXT,
  payment_method TEXT,                 -- cash | upi | card | netbanking | wallet | other
  created_at TEXT NOT NULL DEFAULT utc_now(),
  updated_at TEXT NOT NULL DEFAULT utc_now(),
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_personal_expenses_user_date ON personal_expenses(user_id, date);
${categoryCatalogSql()}
`,
  },
  {
    version: 7,
    name: "sms spend tracking + daily brief",
    sql: `
CREATE TABLE IF NOT EXISTS user_bank_accounts (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_type TEXT NOT NULL DEFAULT 'savings' CHECK (account_type IN ('savings', 'credit_card', 'upi', 'wallet')),
  last4 TEXT,
  match_keywords TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TEXT NOT NULL DEFAULT utc_now()
);
CREATE INDEX IF NOT EXISTS idx_user_bank_accounts_user ON user_bank_accounts(user_id);

CREATE TABLE IF NOT EXISTS sms_webhook_configs (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  daily_brief_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  daily_brief_time TEXT NOT NULL DEFAULT '22:30',
  last_received_at TEXT,
  last_sender TEXT,
  last_status TEXT,
  last_error TEXT,
  last_brief_sent_date TEXT,
  created_at TEXT NOT NULL DEFAULT utc_now(),
  updated_at TEXT NOT NULL DEFAULT utc_now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_sms_webhook_configs_token_hash ON sms_webhook_configs(token_hash);

CREATE TABLE IF NOT EXISTS sms_ingest_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dedupe_hash TEXT NOT NULL,
  sender TEXT NOT NULL DEFAULT '',
  raw_text TEXT NOT NULL,
  received_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ingested', 'ignored', 'duplicate', 'error')),
  ignore_reason TEXT,
  parsed_type TEXT,
  direction TEXT,
  parsed_amount_cents INTEGER,
  parsed_merchant TEXT,
  bank_account_id INTEGER REFERENCES user_bank_accounts(id) ON DELETE SET NULL,
  personal_expense_id INTEGER REFERENCES personal_expenses(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT utc_now(),
  UNIQUE (user_id, dedupe_hash)
);
CREATE INDEX IF NOT EXISTS idx_sms_ingest_logs_user_created ON sms_ingest_logs(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sms_ingest_logs_user_amount ON sms_ingest_logs(user_id, parsed_amount_cents);

ALTER TABLE personal_expenses ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'sms'));
ALTER TABLE personal_expenses ADD COLUMN IF NOT EXISTS txn_type TEXT NOT NULL DEFAULT 'spend' CHECK (txn_type IN ('spend', 'refund', 'self_transfer'));
ALTER TABLE personal_expenses ADD COLUMN IF NOT EXISTS bank_account_id INTEGER REFERENCES user_bank_accounts(id) ON DELETE SET NULL;
ALTER TABLE personal_expenses ADD COLUMN IF NOT EXISTS raw_merchant TEXT;
ALTER TABLE personal_expenses ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_personal_expenses_user_txn_date ON personal_expenses(user_id, txn_type, date);
`,
  },
  {
    // Additive: links between SMS-tracked personal spends and the split / group expense they moved to
    // (or were matched against), so duplicates aren't counted twice and SMS retries stay deduplicated.
    version: 8,
    name: "move personal spends to split",
    sql: `
ALTER TABLE personal_expenses ADD COLUMN IF NOT EXISTS moved_to_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL;
ALTER TABLE sms_ingest_logs ADD COLUMN IF NOT EXISTS split_expense_id INTEGER REFERENCES expenses(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sms_ingest_logs_split ON sms_ingest_logs(split_expense_id);
`,
  },
  {
    // Additive: Web Push (VAPID) subscriptions per device, plus independent push toggles for the Daily Brief
    // reminder and instant SMS alerts. Push delivery is tracked separately from the email brief.
    version: 9,
    name: "pwa web push notifications",
    sql: `
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT utc_now(),
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

ALTER TABLE sms_webhook_configs ADD COLUMN IF NOT EXISTS push_daily_brief_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE sms_webhook_configs ADD COLUMN IF NOT EXISTS push_sms_alert_enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE sms_webhook_configs ADD COLUMN IF NOT EXISTS last_push_brief_sent_date TEXT;
`,
  },
];

// The category catalog (ids, names, icons) lives in ./categories; migration v6 inserts it.
export { GENERAL_CATEGORY_ID } from "./categories";
