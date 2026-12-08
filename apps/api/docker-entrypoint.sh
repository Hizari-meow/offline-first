#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS_ON_BOOT:-true}" = "true" ]; then
  if [ -z "${DIRECT_DATABASE_URL:-}" ]; then
    export DIRECT_DATABASE_URL="${DATABASE_URL}"
  fi
  echo "[boot] Running prisma migrate deploy..."
  ./apps/api/node_modules/.bin/prisma migrate deploy --schema=./apps/api/prisma/schema.prisma
fi

exec "$@"
