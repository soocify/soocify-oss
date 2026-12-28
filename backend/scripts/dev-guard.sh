#!/usr/bin/env bash
# Ensures only one dev server runs for this project.
# Kills any previous nodemon/ts-node started from this directory, then frees the port.
set -u

PORT="${PORT:-3001}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SELF=$$

# 1) Kill stale nodemon / ts-node processes belonging to THIS project only.
pids="$(pgrep -f "$ROOT/node_modules/.bin/(nodemon|ts-node)" 2>/dev/null || true)"
for pid in $pids; do
  [ "$pid" = "$SELF" ] && continue
  kill -9 "$pid" 2>/dev/null || true
done

# 2) Free the port in case something else is still holding it.
port_pids="$(lsof -ti:"$PORT" 2>/dev/null || true)"
for pid in $port_pids; do
  kill -9 "$pid" 2>/dev/null || true
done

# 3) Wait until the port is actually free (max ~5s).
for _ in $(seq 1 25); do
  lsof -ti:"$PORT" >/dev/null 2>&1 || exit 0
  sleep 0.2
done

echo "dev-guard: port $PORT still in use after cleanup" >&2
exit 0
