#!/bin/bash
# Deletes Umami visit statistics older than <months>, in one transaction, and prints how many rows went from each table.
# usage: umami-retention.sh <months>   Connection: PGHOST, PGPORT, PGUSER, PGDATABASE and .pgpass or PGPASSWORD.
# Websites, links, pixels, reports and accounts stay. A session stays while it still has an event.
set -euo pipefail
months=${1:-}
[[ $months =~ ^[0-9]+$ ]] && ((10#$months >= 12)) || { echo 'usage: umami-retention.sh <months, 12 or more>' >&2; exit 64; }
psql -X -q -At -v ON_ERROR_STOP=1 -v months="$months" <<'SQL'
SET lock_timeout = '5s';
SET statement_timeout = '10min';
BEGIN;
SELECT now() - make_interval(months => :months) AS cutoff \gset
SELECT 'older than ' || :'cutoff';
WITH d AS (DELETE FROM event_data WHERE created_at < :'cutoff' RETURNING 1) SELECT 'event_data ' || count(*) FROM d;
WITH d AS (DELETE FROM revenue WHERE created_at < :'cutoff' RETURNING 1) SELECT 'revenue ' || count(*) FROM d;
WITH d AS (DELETE FROM heatmap_event WHERE created_at < :'cutoff' RETURNING 1) SELECT 'heatmap_event ' || count(*) FROM d;
WITH d AS (DELETE FROM error_event WHERE created_at < :'cutoff' RETURNING 1) SELECT 'error_event ' || count(*) FROM d;
WITH d AS (DELETE FROM session_replay WHERE created_at < :'cutoff' RETURNING 1) SELECT 'session_replay ' || count(*) FROM d;
WITH d AS (DELETE FROM session_data WHERE created_at < :'cutoff' RETURNING 1) SELECT 'session_data ' || count(*) FROM d;
WITH d AS (DELETE FROM session_link WHERE created_at < :'cutoff' RETURNING 1) SELECT 'session_link ' || count(*) FROM d;
WITH d AS (DELETE FROM website_event WHERE created_at < :'cutoff' RETURNING 1) SELECT 'website_event ' || count(*) FROM d;
WITH d AS (DELETE FROM session s WHERE created_at < :'cutoff' AND NOT EXISTS (SELECT FROM website_event e WHERE e.session_id = s.session_id) RETURNING 1) SELECT 'session ' || count(*) FROM d;
COMMIT;
SQL
