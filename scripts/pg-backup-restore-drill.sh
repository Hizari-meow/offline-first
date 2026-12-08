#!/usr/bin/env bash
set -euo pipefail

PG_ADMIN_URL="${DRILL_PG_ADMIN_URL:-postgresql://expense:dev_password_change_me@127.0.0.1:5432/postgres}"
PG_BASE_URL="${DRILL_PG_BASE_URL:-postgresql://expense:dev_password_change_me@127.0.0.1:5432}"
SRC_DB="expense_drill_src"
RESTORE_DB="expense_drill_restored"

for cmd in psql pg_dump pg_restore age age-keygen; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Required tool not installed: $cmd" >&2
    exit 1
  fi
done

WORK_DIR="$(mktemp -d)"
on_error() {
  local rc=$?
  local err_detail=""
  if [ -f "${WORK_DIR}/restore.err" ]; then
    err_detail="$(tr '\n' ' ' < "${WORK_DIR}/restore.err" | cut -c1-700 || true)"
  fi
  echo "::error::DRILL_FAILED(rc=$rc) line=${1:-?} cmd=${2:-?} :: ${err_detail}" >&2
  exit "$rc"
}
trap 'on_error "$LINENO" "$BASH_COMMAND"' ERR

cleanup() {
  psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${SRC_DB} WITH (FORCE);" >/dev/null 2>&1 || true
  psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${RESTORE_DB} WITH (FORCE);" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "[drill] Tools: $(pg_dump --version) | age $(age --version)"

psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${SRC_DB} WITH (FORCE);" >/dev/null
psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS ${RESTORE_DB} WITH (FORCE);" >/dev/null
psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${SRC_DB};" >/dev/null
psql "$PG_ADMIN_URL" -v ON_ERROR_STOP=1 -c "CREATE DATABASE ${RESTORE_DB};" >/dev/null

SRC_URL="${PG_BASE_URL}/${SRC_DB}"
RESTORE_URL="${PG_BASE_URL}/${RESTORE_DB}"

echo "[drill] Deploying Prisma schema to synthetic source database..."
DATABASE_URL="$SRC_URL" DIRECT_DATABASE_URL="$SRC_URL" pnpm --filter api prisma:deploy >/dev/null

echo "[drill] Seeding synthetic multi-table test data..."
psql "$SRC_URL" -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
INSERT INTO users (id, email, password_hash, timezone)
VALUES ('01950000-0000-7000-8000-000000000101', 'drill-synthetic@example.invalid', '$argon2id$v=19$m=19456,t=2,p=1$synthetic$synthetic', 'Asia/Ho_Chi_Minh');

INSERT INTO user_sync_counters (user_id, last_version)
VALUES ('01950000-0000-7000-8000-000000000101', 5);

INSERT INTO devices (user_id, id, platform, last_pulled_version)
VALUES ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000201', 'android', 5);

INSERT INTO wallets (user_id, id, name, currency, opening_balance_minor, archived, field_clock, created_at, updated_at, server_version)
VALUES ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000301', 'Ví Drill', 'VND', 1000000, false, '{}', now(), now(), 1);

INSERT INTO categories (user_id, id, name, type, field_clock, created_at, updated_at, server_version)
VALUES ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000401', 'Ăn uống Drill', 'expense', '{}', now(), now(), 2);

INSERT INTO budgets (user_id, id, category_id, period, limit_minor, field_clock, created_at, updated_at, server_version)
VALUES ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000501', '01950000-0000-7000-8000-000000000401', '2026-12', 3000000, '{}', now(), now(), 3);

INSERT INTO transactions (user_id, id, wallet_id, category_id, type, amount_minor, occurred_at, occurred_local_date, note, field_clock, created_at, updated_at, deleted_at, server_version)
VALUES
  ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000601', '01950000-0000-7000-8000-000000000301', '01950000-0000-7000-8000-000000000401', 'expense', 55000, '2026-12-08T10:00:00Z', '2026-12-08', 'Phở bò kiểm chứng backup', '{}', now(), now(), NULL, 4),
  ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000602', '01950000-0000-7000-8000-000000000301', '01950000-0000-7000-8000-000000000401', 'expense', 12000, '2026-12-08T11:00:00Z', '2026-12-08', 'Tombstone drill', '{}', now(), now(), '2026-12-08T11:05:00Z', 5);

INSERT INTO processed_ops (user_id, op_id, result)
VALUES ('01950000-0000-7000-8000-000000000101', '01950000-0000-7000-8000-000000000701', '{"status":"applied"}');
SQL

AGE_KEY_FILE="${WORK_DIR}/drill.key"
age-keygen -o "$AGE_KEY_FILE" >/dev/null 2>&1
AGE_PUB="$(grep '^# public key:' "$AGE_KEY_FILE" | sed 's/^# public key: //')"

echo "[drill] Creating encrypted backup with age..."
BACKUP_DATABASE_URL="$SRC_URL" \
BACKUP_AGE_PUBLIC_KEY="$AGE_PUB" \
BACKUP_OUTPUT_DIR="$WORK_DIR" \
BACKUP_STAMP="drill" \
  bash scripts/pg-backup-encrypted.sh

ENC_FILE="${WORK_DIR}/expense-backup-drill.dump.age"
if grep -q "PGDMP" "$ENC_FILE" || grep -q "drill-synthetic" "$ENC_FILE"; then
  echo "Backup file appears unencrypted!" >&2
  exit 1
fi

echo "[drill] Verifying SHA-256 and restoring into clean database..."
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum -c "${ENC_FILE}.sha256" >/dev/null
else
  shasum -a 256 -c "${ENC_FILE}.sha256" >/dev/null
fi

age -d -i "$AGE_KEY_FILE" "$ENC_FILE" \
  | pg_restore --exit-on-error --single-transaction --no-owner --no-acl -d "$RESTORE_URL" 2>"${WORK_DIR}/restore.err"

QUERY_CHECK="SELECT (SELECT COUNT(*) FROM users) AS users_n, (SELECT COUNT(*) FROM wallets) AS wallets_n, (SELECT COUNT(*) FROM categories) AS cats_n, (SELECT COUNT(*) FROM budgets) AS budgets_n, (SELECT COUNT(*) FROM transactions) AS tx_n, (SELECT COALESCE(SUM(amount_minor),0) FROM transactions WHERE deleted_at IS NULL) AS live_sum, (SELECT last_version FROM user_sync_counters LIMIT 1) AS counter_v, (SELECT COUNT(*) FROM processed_ops) AS ops_n;"

SRC_STATS="$(psql "$SRC_URL" -t -A -c "$QUERY_CHECK")"
RESTORE_STATS="$(psql "$RESTORE_URL" -t -A -c "$QUERY_CHECK")"

echo "[drill] Source stats:   $SRC_STATS"
echo "[drill] Restored stats: $RESTORE_STATS"

if [ "$SRC_STATS" != "$RESTORE_STATS" ]; then
  echo "Restore mismatch between source and restored database!" >&2
  exit 1
fi

echo "[drill] Encrypted backup & restore verification PASSED."
