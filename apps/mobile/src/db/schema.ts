export const SCHEMA_V1 = /* sql */ `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS wallets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  currency TEXT NOT NULL CHECK (length(currency) = 3),
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);

CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  type TEXT NOT NULL CHECK (type IN ('income', 'expense')),
  icon TEXT,
  color TEXT,
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);

CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL,
  to_wallet_id TEXT,
  category_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  occurred_at TEXT NOT NULL,
  occurred_local_date TEXT NOT NULL,
  note TEXT CHECK (note IS NULL OR length(note) <= 500),
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER,
  CHECK (
    (type = 'transfer' AND to_wallet_id IS NOT NULL AND to_wallet_id <> wallet_id AND category_id IS NULL)
    OR (type <> 'transfer' AND to_wallet_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS tx_wallet_date ON transactions(wallet_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tx_cat_date ON transactions(category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS tx_date ON transactions(occurred_local_date) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  period TEXT NOT NULL,
  limit_minor INTEGER NOT NULL CHECK (limit_minor > 0),
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);

CREATE INDEX IF NOT EXISTS budget_period ON budgets(period) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS budgets_unique_live ON budgets(category_id, period) WHERE deleted_at IS NULL;

-- Chỉ có ở client
CREATE TABLE IF NOT EXISTS outbox (
  op_id TEXT PRIMARY KEY,
  entity TEXT NOT NULL CHECK (entity IN ('wallet', 'category', 'budget', 'transaction')),
  entity_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'failed')),
  last_error TEXT
);

CREATE INDEX IF NOT EXISTS outbox_status ON outbox(status, created_at);
CREATE INDEX IF NOT EXISTS outbox_entity ON outbox(entity, entity_id);

CREATE TABLE IF NOT EXISTS sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const SCHEMA_V2 = /* sql */ `
DROP INDEX IF EXISTS budgets_unique_live;
CREATE INDEX IF NOT EXISTS budget_cat_period ON budgets(category_id, period) WHERE deleted_at IS NULL;
`;
