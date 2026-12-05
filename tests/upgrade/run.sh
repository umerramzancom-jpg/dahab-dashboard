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
# fingerprint of existing business data BEFORE 0008-0023, compared AFTER (nothing may be lost or changed by the later migrations)
FP="select md5(string_agg(t, '|' order by t)) from (select 'p'||id||name||selling_price::text t from products union all select 'c'||id||cost_key||basis||value::text from product_costs union all select 'o'||id||order_ref||status||coalesce(refund_amount,0)::text from orders union all select 'i'||id||unit_cost_snapshot::text||quantity::text from order_items union all select 'k'||id||cost_type||amount::text from order_costs) x"
BEFORE=$($PS "psql -At -d dahab_upg -c \"$FP\"")
for f in supabase/migrations/0008_*.sql supabase/migrations/0009_*.sql supabase/migrations/0010_*.sql supabase/migrations/0011_*.sql supabase/migrations/0012_*.sql supabase/migrations/0013_*.sql supabase/migrations/0014_*.sql supabase/migrations/0015_*.sql supabase/migrations/0016_*.sql supabase/migrations/0017_*.sql supabase/migrations/0018_*.sql supabase/migrations/0019_*.sql supabase/migrations/0020_*.sql supabase/migrations/0021_*.sql supabase/migrations/0022_*.sql supabase/migrations/0023_*.sql; do $PS "psql -q -v ON_ERROR_STOP=1 -d dahab_upg -f $f" 2>&1 | grep -v NOTICE || true; done
AFTER=$($PS "psql -At -d dahab_upg -c \"$FP\"")
if [ "$BEFORE" != "$AFTER" ]; then echo "UPGRADE FAILED: data changed by migrations 0008-0023 ($BEFORE vs $AFTER)"; exit 1; fi
echo "0008-0023 left all existing data unchanged"
test "$($PS "psql -At -d dahab_upg -c \"select count(*) from product_costs where mode <> 'custom'\"")" = "0" || { echo "UPGRADE FAILED: existing product costs should all be custom overrides"; exit 1; }
$PS "psql -q -d dahab_upg -f tests/api/after-migrations.sql" >/dev/null
$PS "psql -q -v ON_ERROR_STOP=1 -d dahab_upg -f tests/upgrade/check-new.sql" 2>&1 | grep -v NOTICE
