#!/usr/bin/env bash
# Update Poker Pros on the server to the latest code on GitHub.
# Live tables are saved in the database, so games in progress continue after the restart.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "♠ Pulling latest code"
git fetch --quiet origin main
git reset --hard origin/main

echo "♠ Rebuilding and restarting"
COMPOSE="docker compose"
docker info >/dev/null 2>&1 || COMPOSE="sudo docker compose"
PROFILE=""
grep -q '^TURN_URL=turn:' .env 2>/dev/null && PROFILE="--profile turn"
$COMPOSE $PROFILE up -d --build --remove-orphans
$COMPOSE ps

echo "♠ Cleaning up old images"
docker image prune -f >/dev/null 2>&1 || sudo docker image prune -f >/dev/null

echo "♠ Waiting for the app to report healthy"
for i in $(seq 1 30); do
  if $COMPOSE exec -T app node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    echo "♠ Deployed $(git log -1 --format='%h %s')"
    exit 0
  fi
  sleep 3
done
echo "App did not become healthy — check: $COMPOSE logs --tail=100 app" >&2
exit 1
