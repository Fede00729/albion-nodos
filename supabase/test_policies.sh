#!/usr/bin/env bash
# Tests schema.sql and its security rules on a local Postgres, without touching Supabase.
# Needs Postgres installed (on Mac: brew install postgresql@16).
# Usage: bash supabase/test_policies.sh
set -euo pipefail
cd "$(dirname "$0")"
DIR=$(mktemp -d)
PORT=54329
initdb -D "$DIR/data" -A trust -U postgres >/dev/null
pg_ctl -D "$DIR/data" -o "-p $PORT -k $DIR" -l "$DIR/log" start >/dev/null
trap 'pg_ctl -D "$DIR/data" stop >/dev/null; rm -rf "$DIR"' EXIT
sleep 2
P="psql -h $DIR -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$P -c "create database policies"
$P -d policies -f mock_supabase.sql 2>/dev/null
$P -d policies -f schema.sql 2>/dev/null
$P -d policies -f schema.sql 2>/dev/null   # twice: it must be re-runnable without breaking
$P -d policies -f test_policies.sql -tA | tail -1
