#!/usr/bin/env bash
set -euo pipefail

: "${BACKUP_DATABASE_URL:?Missing BACKUP_DATABASE_URL}"
: "${BACKUP_AGE_PUBLIC_KEY:?Missing BACKUP_AGE_PUBLIC_KEY}"

if ! [[ "$BACKUP_AGE_PUBLIC_KEY" =~ ^age1[0-9a-z]{20,}$ ]]; then
  echo "BACKUP_AGE_PUBLIC_KEY must be a valid age recipient (age1...)" >&2
  exit 1
fi

for cmd in pg_dump age; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Required tool not installed: $cmd" >&2
    exit 1
  fi
done

OUT_DIR="${BACKUP_OUTPUT_DIR:-backups}"
mkdir -p "$OUT_DIR"
STAMP="${BACKUP_STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
OUT_FILE="${OUT_DIR}/expense-backup-${STAMP}.dump.age"

# Stream trực tiếp pg_dump | age để không bao giờ ghi file dump plaintext xuống đĩa.
pg_dump --format=custom --no-owner --no-acl "$BACKUP_DATABASE_URL" \
  | age -r "$BACKUP_AGE_PUBLIC_KEY" -o "$OUT_FILE"

if [ ! -s "$OUT_FILE" ]; then
  echo "Encrypted backup output is empty: $OUT_FILE" >&2
  exit 1
fi

HEADER="$(head -n 1 "$OUT_FILE")"
if [ "$HEADER" != "age-encryption.org/v1" ]; then
  echo "Encrypted backup does not have expected age header: $HEADER" >&2
  exit 1
fi

if command -v sha256sum >/dev/null 2>&1; then
  sha256sum "$OUT_FILE" > "${OUT_FILE}.sha256"
else
  shasum -a 256 "$OUT_FILE" > "${OUT_FILE}.sha256"
fi

echo "Encrypted backup written: $OUT_FILE ($(wc -c < "$OUT_FILE" | tr -d ' ') bytes)"
