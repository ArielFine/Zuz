#!/usr/bin/env bash
# Runs the migration and scenario tests against a throwaway local Postgres database.
# Usage: scripts/test-db.sh   (needs psql and a local Postgres you can create databases on)
set -eo pipefail
cd "$(dirname "$0")/.."
DB=zuz_test
PSQL=${PSQL:-psql}
$PSQL -q -c "drop database if exists $DB" postgres
$PSQL -q -c "create database $DB" postgres
$PSQL -q -v ON_ERROR_STOP=1 -d $DB -f supabase/tests/supabase_stub.sql
$PSQL -q -v ON_ERROR_STOP=1 -d $DB -f supabase/migrations/0001_init.sql
# 0002 and 0011 need Supabase storage and 0007 needs Supabase Cron, so those are left out here.
# 0008 runs against small stand-ins for Vault and pg_net (supabase/tests/cron_stub.sql).
$PSQL -q -v ON_ERROR_STOP=1 -d $DB -f supabase/tests/cron_stub.sql
for m in 0003_table_grants 0004_open_joining 0005_bank_details 0006_emails 0008_email_health 0009_communities 0010_feedback 0012_stats; do
  $PSQL -q -v ON_ERROR_STOP=1 -d $DB -f supabase/migrations/$m.sql
done
for t in scenario communities; do
  $PSQL -q -v ON_ERROR_STOP=1 -d $DB -f supabase/tests/$t.sql -o /dev/null 2>&1 | sed "s/^psql:[^ ]* NOTICE:  //"
done
echo "ALL TESTS PASSED"
