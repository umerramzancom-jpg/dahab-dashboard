#!/bin/sh
# Upgrade-path test: build a populated database at schema 0006, apply 0007, prove no data is lost or misassigned.
set -e
cd "$(dirname "$0")/../.."
pg_ctlcluster 16 main start 2>/dev/null || true; sleep 1
PS="su postgres -c"
$PS "psql -q -c 'drop database if exists dahab_upg' -c 'create database dahab_upg'" 2>&1 | grep -v NOTICE || true
$PS "psql -q -d dahab_upg -f tests/api/stub-auth.sql" 2>&1 | grep -v NOTICE || true
for f in supabase/migrations/000[1-6]_*.sql; do $PS "psql -q -v ON_ERROR_STOP=1 -d dahab_upg -f $f"; done
$PS "psql -q -v ON_ERROR_STOP=1 -d dahab_upg -f tests/upgrade/seed-old.sql" 2>&1 | grep -v NOTICE || true
$PS "psql -q -v ON_ERROR_STOP=1 -d dahab_upg -f supabase/migrations/0007_projects.sql" 2>&1 | grep -v NOTICE || true
$PS "psql -q -d dahab_upg -f tests/api/after-migrations.sql" >/dev/null
$PS "psql -q -v ON_ERROR_STOP=1 -d dahab_upg -f tests/upgrade/check-new.sql" 2>&1 | grep -v NOTICE
