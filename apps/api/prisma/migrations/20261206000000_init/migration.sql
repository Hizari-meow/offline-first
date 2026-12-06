CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ───────── Tài khoản ─────────
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  password_hash text   NOT NULL,
  timezone      text   NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                   uuid NOT NULL,
  platform             text NOT NULL CHECK (platform IN ('ios', 'android')),
  push_token           text,
  last_pulled_version  bigint NOT NULL DEFAULT 0,
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX devices_user_idx ON devices(user_id);

CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id    uuid NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  replaced_by  uuid REFERENCES refresh_tokens(id)
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens(user_id, family_id);

-- ───────── Hạ tầng sync ─────────
CREATE TABLE user_sync_counters (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_version bigint NOT NULL DEFAULT 0
);

CREATE TABLE processed_ops (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  op_id      uuid NOT NULL,
  result     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
CREATE INDEX processed_ops_created_idx ON processed_ops(created_at);

-- ───────── Dữ liệu nghiệp vụ (ADR-0010 composite keys, ADR-0009 categories.parent_id no FK) ─────────
CREATE TABLE wallets (
  user_id                uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                     uuid NOT NULL,
  name                   text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  currency               char(3) NOT NULL,
  opening_balance_minor  bigint NOT NULL DEFAULT 0,
  archived               boolean NOT NULL DEFAULT false,
  field_clock            jsonb NOT NULL DEFAULT '{}',
  created_at             timestamptz NOT NULL,
  updated_at             timestamptz NOT NULL,
  deleted_at             timestamptz,
  server_version         bigint NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX wallets_sync_idx ON wallets(user_id, server_version);

CREATE TABLE categories (
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id             uuid NOT NULL,
  parent_id      uuid,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  type           text NOT NULL CHECK (type IN ('income', 'expense')),
  icon           text,
  color          text,
  field_clock    jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  deleted_at     timestamptz,
  server_version bigint NOT NULL,
  PRIMARY KEY (user_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX categories_sync_idx ON categories(user_id, server_version);
CREATE INDEX categories_parent_idx ON categories(user_id, parent_id);

CREATE TABLE transactions (
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id                   uuid NOT NULL,
  wallet_id            uuid NOT NULL,
  to_wallet_id         uuid,
  category_id          uuid,
  type                 text NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
  amount_minor         bigint NOT NULL CHECK (amount_minor > 0),
  occurred_at          timestamptz NOT NULL,
  occurred_local_date  date NOT NULL,
  note                 text CHECK (char_length(note) <= 500),
  field_clock          jsonb NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL,
  updated_at           timestamptz NOT NULL,
  deleted_at           timestamptz,
  server_version       bigint NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id, wallet_id) REFERENCES wallets(user_id, id),
  FOREIGN KEY (user_id, to_wallet_id) REFERENCES wallets(user_id, id),
  FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id),
  CONSTRAINT transfer_shape CHECK (
    (type = 'transfer' AND to_wallet_id IS NOT NULL AND to_wallet_id <> wallet_id AND category_id IS NULL)
    OR (type <> 'transfer' AND to_wallet_id IS NULL)
  )
);
CREATE INDEX transactions_sync_idx   ON transactions(user_id, server_version);
CREATE INDEX transactions_wallet_idx ON transactions(user_id, wallet_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX transactions_cat_idx    ON transactions(user_id, category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX transactions_date_idx   ON transactions(user_id, occurred_local_date) WHERE deleted_at IS NULL;

CREATE TABLE budgets (
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id             uuid NOT NULL,
  category_id    uuid NOT NULL,
  period         text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  limit_minor    bigint NOT NULL CHECK (limit_minor > 0),
  field_clock    jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  deleted_at     timestamptz,
  server_version bigint NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id)
);
CREATE INDEX budgets_sync_idx ON budgets(user_id, server_version);
CREATE UNIQUE INDEX budgets_unique_live ON budgets(user_id, category_id, period) WHERE deleted_at IS NULL;
