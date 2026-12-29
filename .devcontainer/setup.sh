#!/usr/bin/env bash
# First-run setup inside the dev container. Safe to re-run.
set -euo pipefail
cd "$(dirname "$0")/.."

sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg >/dev/null
corepack enable >/dev/null 2>&1 || npm install -g yarn >/dev/null

[ -f backend/.env ] || cp backend/.env.example backend/.env
[ -f frontend/.env.local ] || cp frontend/.env.example frontend/.env.local

(cd frontend && yarn install --frozen-lockfile)
(cd backend && cargo build -p soocify-cli -p soocify-server)

# The database container starts with the dev container; wait for it, then create the tables.
for _ in $(seq 1 30); do (echo > /dev/tcp/postgres/5432) 2>/dev/null && break; sleep 2; done
(cd backend && cargo run -q -p soocify-cli -- migrate && cargo run -q -p soocify-cli -- seed)

cat <<'MSG'

Ready. Start the app:
  cd backend  && cargo run -p soocify-server    # API  :3001
  cd frontend && yarn dev                        # web  :3000
Run every check: ./scripts/test-all.sh
MSG
