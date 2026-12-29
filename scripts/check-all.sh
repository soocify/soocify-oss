#!/usr/bin/env bash
# Run the same checks CI runs on a pull request, before you push.
#
#   ./scripts/check-all.sh           everything that does not need a database
#   ./scripts/check-all.sh --full    also runs backend tests that need Postgres
#                                    (set DB_* like backend/.env.example)
#
# Needs: Rust 1.88 (rustfmt, clippy), Node 22 + yarn. Optional: cargo-deny
# (cargo install cargo-deny), actionlint, osv-scanner — skipped with a note if missing.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FULL=0; [ "${1:-}" = "--full" ] && FULL=1
failed=()
step() { printf '\n\033[1m▶ %s\033[0m\n' "$1"; }
run() {
  local name="$1"; shift
  step "$name"
  if "$@"; then printf '\033[32m✓ %s\033[0m\n' "$name"; else printf '\033[31m✗ %s\033[0m\n' "$name"; failed+=("$name"); fi
}
optional() {
  local tool="$1" name="$2"; shift 2
  if command -v "$tool" >/dev/null 2>&1; then run "$name" "$@"; else step "$name"; echo "  skipped: install $tool to run it (CI runs it anyway)"; fi
}

cd "$ROOT/backend"
run "Rust format"          cargo fmt --all -- --check
run "Rust clippy"          cargo clippy --workspace --all-targets -- -D warnings
if [ "$FULL" = 1 ]; then
  run "Rust tests"         cargo test --workspace
  run "Migrations apply"   cargo run -q -p soocify-cli -- migrate
else
  run "Rust unit tests"    cargo test --workspace --lib
fi
optional cargo-deny "Rust dependencies (advisories, licences, sources)" cargo deny check advisories licenses bans sources

cd "$ROOT/frontend"
[ -d node_modules ] || yarn install --frozen-lockfile
run "Frontend lint"        yarn -s lint
run "Frontend typecheck"   npx tsc --noEmit -p tsconfig.json
run "Frontend unit tests"  yarn -s test
run "Frontend build"       env NEXT_TELEMETRY_DISABLED=1 yarn -s build

cd "$ROOT"
optional actionlint  "Workflow files"   actionlint
optional osv-scanner "Known vulnerabilities in lockfiles" osv-scanner scan source --lockfile backend/Cargo.lock --lockfile frontend/yarn.lock

step "Open-core boundary"
if git ls-files | grep -qE '(^|/)ee/|(^|/)\.env$'; then
  echo "  private ee/ paths or .env files are tracked"; failed+=("Open-core boundary")
else
  printf '\033[32m✓ Open-core boundary\033[0m\n'
fi

echo
if [ ${#failed[@]} -eq 0 ]; then
  printf '\033[32mAll checks passed.\033[0m Browser tests (yarn test:e2e) and Docker builds run in CI.\n'
else
  printf '\033[31m%d check(s) failed:\033[0m\n' "${#failed[@]}"; printf '  - %s\n' "${failed[@]}"; exit 1
fi
