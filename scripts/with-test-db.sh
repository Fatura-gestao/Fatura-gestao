#!/usr/bin/env bash
# Sobe um PostgreSQL descartável, exporta TEST_DATABASE_URL, roda o comando e derruba tudo.
# Uso: bash scripts/with-test-db.sh npx vitest run --project integration
# Se TEST_DATABASE_URL já estiver definida, só executa o comando (ex.: banco de CI).
set -euo pipefail
if [ -n "${TEST_DATABASE_URL:-}" ]; then exec "$@"; fi

BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1 || true)"
[ -z "$BIN" ] && BIN="$(dirname "$(command -v pg_ctl)")"
PORT="${TEST_PGPORT:-54329}"
DIR="$(mktemp -d "${TMPDIR:-/tmp}/pgtest.XXXXXX")"
RUN=""
if [ "$(id -u)" = "0" ]; then chown postgres "$DIR"; RUN="su postgres -c"; fi
run() { if [ -n "$RUN" ]; then $RUN "$*"; else bash -c "$*"; fi; }

cleanup() { run "$BIN/pg_ctl -D $DIR/data stop -m immediate -w >/dev/null 2>&1" || true; rm -rf "$DIR"; }
trap cleanup EXIT

run "$BIN/initdb -D $DIR/data -A trust -U postgres >/dev/null"
run "$BIN/pg_ctl -D $DIR/data -o '-p $PORT -k $DIR -c listen_addresses=127.0.0.1 -c fsync=off' -l $DIR/pg.log -w start >/dev/null"
export TEST_DATABASE_URL="postgres://postgres@127.0.0.1:$PORT/postgres"
"$@"
