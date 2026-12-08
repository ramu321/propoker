#!/usr/bin/env bash
# Restore the database from a backup file in ./backups (or import a dump from Neon).
#   deploy/restore-backup.sh backups/poker-20261207-0300.sql.gz
#   deploy/restore-backup.sh neon-export.sql
set -euo pipefail
cd "$(dirname "$0")/.."
FILE="${1:?Usage: deploy/restore-backup.sh <backup .sql or .sql.gz>}"
COMPOSE="docker compose"
docker info >/dev/null 2>&1 || COMPOSE="sudo docker compose"

read -rp "This replaces ALL current data with $FILE. Type YES to continue: " ok
[[ "$ok" == "YES" ]] || { echo "Cancelled."; exit 1; }

$COMPOSE stop app
$COMPOSE exec -T db psql -U poker -d postgres -c "drop database if exists poker with (force);" -c "create database poker owner poker;"
if [[ "$FILE" == *.gz ]]; then gunzip -c "$FILE"; else cat "$FILE"; fi | $COMPOSE exec -T db psql -q -U poker -d poker
$COMPOSE start app
echo "♠ Restored from $FILE"
