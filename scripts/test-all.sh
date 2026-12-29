#!/usr/bin/env bash
# One-command local test and verification runner for Soocify OSS.
# Run before opening a pull request or syncing a fork.
set -euo pipefail
set -o errtrace

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

RUN_LIVE_DB=0
RUN_E2E=0
SKIP_BUILD=0
CURRENT_STEP="initialization"
PASSED_STEPS=()

usage() {
  cat <<'EOF'
Usage: ./scripts/test-all.sh [OPTIONS]

Run local verification checks for Soocify OSS before opening a pull request.

Default (no flags) runs all offline checks:
  - Backend (Rust): cargo fmt --check, cargo clippy -D warnings, cargo test --workspace --locked
  - Frontend: yarn lint, yarn type-check, yarn test, yarn build
  - Governance: LICENSE & CODEOWNERS integrity check
  - Database: SQL migration naming & prefix uniqueness check
  - Hygiene: Open-core boundary & secret leak check

Options:
  --live-db      Also run soocify-cli migrate (x2), soocify-cli seed (x2),
                 and Rust live API E2E tests against PostgreSQL
  --e2e          Also run Playwright browser end-to-end tests (yarn test:e2e)
  --skip-build   Skip frontend production build (yarn build) for fast iteration
  -h, --help     Show this help message and exit

Environment (used with --live-db / --e2e):
  DATABASE_URL or DB_HOST, DB_PORT, DB_USERNAME, DB_PASSWORD, DB_NAME
  E2E_BASE_URL (default: http://localhost:3000)
  E2E_API_URL  (default: http://localhost:3001/api/v1)
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --live-db)
      RUN_LIVE_DB=1
      shift
      ;;
    --e2e)
      RUN_E2E=1
      shift
      ;;
    --skip-build)
      SKIP_BUILD=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Error: unknown option "%s"\n\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

on_error() {
  local exit_code=$?
  printf '\n============================================================\n' >&2
  printf 'FAIL: %s (exit code %d)\n' "$CURRENT_STEP" "$exit_code" >&2
  printf '============================================================\n' >&2
  exit "$exit_code"
}
trap on_error ERR

banner() {
  printf '\n============================================================\n'
  printf '▶ %s\n' "$1"
  printf '============================================================\n'
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    printf 'Error: required command "%s" not found in PATH.\n' "$1" >&2
    exit 1
  fi
}

mark_pass() {
  printf '✓ PASS: %s\n' "$1"
  PASSED_STEPS+=("$1")
}

check_license_and_codeowners() {
  local license_file="$ROOT_DIR/LICENSE"
  local codeowners_file="$ROOT_DIR/.github/CODEOWNERS"

  if [ ! -s "$license_file" ]; then
    printf 'Error: LICENSE file is missing or empty.\n' >&2
    return 1
  fi
  if ! grep -qF "PolyForm Noncommercial License 1.0.0" "$license_file"; then
    printf 'Error: LICENSE must retain PolyForm Noncommercial License 1.0.0.\n' >&2
    return 1
  fi
  if ! grep -qF "Required Notice: Copyright 2026 Soocify" "$license_file"; then
    printf 'Error: LICENSE must retain the Required Notice line.\n' >&2
    return 1
  fi

  if [ ! -s "$codeowners_file" ]; then
    printf 'Error: .github/CODEOWNERS is missing or empty.\n' >&2
    return 1
  fi
  if ! grep -qE '^\*[[:space:]]+@' "$codeowners_file"; then
    printf 'Error: .github/CODEOWNERS must define a default (*) owner.\n' >&2
    return 1
  fi
  if ! grep -qF "/LICENSE" "$codeowners_file"; then
    printf 'Error: .github/CODEOWNERS must protect /LICENSE.\n' >&2
    return 1
  fi
  if ! grep -qF "/.github/" "$codeowners_file"; then
    printf 'Error: .github/CODEOWNERS must protect /.github/.\n' >&2
    return 1
  fi
}

check_sql_migrations() {
  local mig_dir=""
  if [ -d "$ROOT_DIR/backend/migrations" ]; then
    mig_dir="$ROOT_DIR/backend/migrations"
  elif [ -d "$ROOT_DIR/backend/crates/core/migrations" ]; then
    mig_dir="$ROOT_DIR/backend/crates/core/migrations"
  else
    printf 'Error: could not find SQL migrations directory under backend/.\n' >&2
    return 1
  fi

  local count=0
  local prev_prefix=""
  local name_re='^[0-9]{3,}_[a-z0-9_]+\.sql$'
  local file fname prefix

  for file in "$mig_dir"/*.sql; do
    if [ ! -e "$file" ]; then
      break
    fi
    count=$((count + 1))
    fname="$(basename "$file")"
    if [[ ! "$fname" =~ $name_re ]]; then
      printf 'Error: migration "%s" does not match %s\n' "$fname" "$name_re" >&2
      return 1
    fi
    if [ ! -s "$file" ]; then
      printf 'Error: migration "%s" is empty.\n' "$fname" >&2
      return 1
    fi
    prefix="${fname%%_*}"
    if [ "$prefix" = "$prev_prefix" ]; then
      printf 'Error: duplicate migration numeric prefix "%s" (%s).\n' "$prefix" "$fname" >&2
      return 1
    fi
    prev_prefix="$prefix"
  done

  if [ "$count" -eq 0 ]; then
    printf 'Error: no .sql migration files found in %s.\n' "$mig_dir" >&2
    return 1
  fi
  printf 'Validated %d SQL migration file(s) in %s.\n' "$count" "${mig_dir#"$ROOT_DIR"/}"
}

check_open_core_and_leaks() {
  cd "$ROOT_DIR"

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    printf 'Warning: not inside a git worktree; skipping git-indexed leak scan.\n'
    return 0
  fi

  local failed=0

  local ee_files
  ee_files="$(git ls-files \
    'ee/**' '*/ee/**' \
    'backend/crates/core/src/modules/platform_admin/**' \
    'backend/crates/core/src/modules/billing/**' \
    'backend/crates/core/src/modules/payments/**' \
    'backend/crates/core/src/modules/marketplace/**' \
    'backend/crates/core/src/modules/advocacy/**' \
    'backend/crates/core/src/modules/community/**' \
    'backend/crates/core/src/modules/referrals/**' \
    'backend/crates/core/src/modules/coupons/**' \
    'backend/crates/core/src/modules/blog/**' \
    'frontend/src/app/platform-admin/**' \
    'frontend/src/app/(dashboard)/billing/**' \
    'frontend/src/app/(dashboard)/advocacy/**' \
    'frontend/src/app/(dashboard)/community/**' \
    'frontend/src/app/(dashboard)/community-feed/**' \
    2>/dev/null || true)"
  if [ -n "$ee_files" ]; then
    printf 'Error: forbidden private paths found:\n%s\n' "$ee_files" >&2
    failed=1
  fi

  local env_files
  env_files="$(git ls-files | grep -E '(^|/)\.env(\.[^/]+)?$' | grep -vE '\.example$' || true)"
  if [ -n "$env_files" ]; then
    printf 'Error: committed .env files are forbidden:\n%s\n' "$env_files" >&2
    failed=1
  fi

  local key_files
  key_files="$(git ls-files | grep -iE '\.(pem|key|p12|pfx)$' || true)"
  if [ -n "$key_files" ]; then
    printf 'Error: private key files are forbidden:\n%s\n' "$key_files" >&2
    failed=1
  fi

  local private_imports
  private_imports="$(git grep -nE \
    "(from ['\"][^'\"]*/(ee|billing|payments|marketplace|advocacy|referrals|coupons|blog|platform-admin)(/|['\"])|modules/community/|^[[:space:]]*use[[:space:]]+soocify_ee|crate::modules::(billing|payments|marketplace|advocacy|community|referrals|coupons|blog|platform_admin))" \
    -- 'frontend/src' 'backend/crates' 2>/dev/null || true)"
  if [ -n "$private_imports" ]; then
    printf 'Error: forbidden private module imports detected:\n%s\n' "$private_imports" >&2
    failed=1
  fi

  # Patterns use single-char brackets so this script never embeds literal secret or home-path strings.
  local secret_re
  secret_re="(^|[^A-Za-z0-9_])([s]k_live_[A-Za-z0-9]{16,}|[s]k-(proj-|ant-)?[A-Za-z0-9_-]{24,}|[A]KIA[0-9A-Z]{16}([^A-Za-z0-9_]|$)|[g]hp_[A-Za-z0-9]{30,}|[x]ox[baprs]-[A-Za-z0-9-]{16,}|[E]AA[A-Za-z0-9]{30,})|-----BEGIN (RSA |EC |OPENSSH )?[P]RIVATE KEY-----"
  local secret_hits
  secret_hits="$(git grep -nE "$secret_re" -- ':!.github/workflows/leak-check.yml' ':!scripts/test-all.sh' 2>/dev/null || true)"
  if [ -n "$secret_hits" ]; then
    printf 'Error: potential secret or private key detected:\n%s\n' "$secret_hits" >&2
    failed=1
  fi

  local local_path_re
  local_path_re='(/[U]sers/[A-Za-z0-9._-]+/|/[h]ome/[A-Za-z0-9._-]+/)'
  local local_paths
  local_paths="$(git grep -nE "$local_path_re" -- ':!.github/workflows/leak-check.yml' ':!scripts/test-all.sh' 'frontend/src' 'backend/crates' 'backend/tests' 2>/dev/null || true)"
  if [ -n "$local_paths" ]; then
    printf 'Error: local machine path detected in source:\n%s\n' "$local_paths" >&2
    failed=1
  fi

  return "$failed"
}

# ---------------------------------------------------------------------------
# 1. Backend (Rust) offline checks
# ---------------------------------------------------------------------------
require_cmd cargo

CURRENT_STEP="Backend Rust: cargo fmt"
banner "$CURRENT_STEP"
(cd "$ROOT_DIR/backend" && cargo fmt --all -- --check)
mark_pass "$CURRENT_STEP"

CURRENT_STEP="Backend Rust: cargo clippy"
banner "$CURRENT_STEP"
(cd "$ROOT_DIR/backend" && cargo clippy --workspace --all-targets -- -D warnings)
mark_pass "$CURRENT_STEP"

CURRENT_STEP="Backend Rust: cargo test --workspace --locked"
banner "$CURRENT_STEP"
(cd "$ROOT_DIR/backend" && cargo test --workspace --locked)
mark_pass "$CURRENT_STEP"

# ---------------------------------------------------------------------------
# 2. Frontend offline checks
# ---------------------------------------------------------------------------
require_cmd yarn

if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  CURRENT_STEP="Frontend: yarn install --frozen-lockfile"
  banner "$CURRENT_STEP"
  (cd "$ROOT_DIR/frontend" && yarn install --frozen-lockfile)
  mark_pass "$CURRENT_STEP"
fi

CURRENT_STEP="Frontend: yarn lint"
banner "$CURRENT_STEP"
(cd "$ROOT_DIR/frontend" && yarn lint)
mark_pass "$CURRENT_STEP"

CURRENT_STEP="Frontend: yarn type-check"
banner "$CURRENT_STEP"
(cd "$ROOT_DIR/frontend" && yarn type-check)
mark_pass "$CURRENT_STEP"

CURRENT_STEP="Frontend: yarn test"
banner "$CURRENT_STEP"
(cd "$ROOT_DIR/frontend" && yarn test)
mark_pass "$CURRENT_STEP"

if [ "$SKIP_BUILD" -eq 0 ]; then
  CURRENT_STEP="Frontend: yarn build"
  banner "$CURRENT_STEP"
  (cd "$ROOT_DIR/frontend" && NEXT_TELEMETRY_DISABLED=1 yarn build)
  mark_pass "$CURRENT_STEP"
else
  banner "Frontend: yarn build (skipped via --skip-build)"
fi

# ---------------------------------------------------------------------------
# 3. Governance, migrations & open-core leak checks
# ---------------------------------------------------------------------------
CURRENT_STEP="Governance: LICENSE & CODEOWNERS integrity"
banner "$CURRENT_STEP"
check_license_and_codeowners
mark_pass "$CURRENT_STEP"

CURRENT_STEP="Database: SQL migration naming check"
banner "$CURRENT_STEP"
check_sql_migrations
mark_pass "$CURRENT_STEP"

CURRENT_STEP="Security: Open-core boundary & secret leak check"
banner "$CURRENT_STEP"
check_open_core_and_leaks
mark_pass "$CURRENT_STEP"

# ---------------------------------------------------------------------------
# 4. Optional live PostgreSQL checks (--live-db)
# ---------------------------------------------------------------------------
if [ "$RUN_LIVE_DB" -eq 1 ]; then
  export DB_HOST="${DB_HOST:-localhost}"
  export DB_PORT="${DB_PORT:-5432}"
  export DB_USERNAME="${DB_USERNAME:-soocify}"
  export DB_PASSWORD="${DB_PASSWORD:-soocify}"
  export DB_NAME="${DB_NAME:-soocify}"
  export JWT_SECRET="${JWT_SECRET:-local-test-jwt-secret-not-for-production}"
  export JWT_REFRESH_SECRET="${JWT_REFRESH_SECRET:-local-test-refresh-secret-not-for-production}"
  export ENCRYPTION_KEY="${ENCRYPTION_KEY:-0000000000000000000000000000000000000000000000000000000000000000}"

  CURRENT_STEP="Live DB: soocify-cli migrate (run 1 & idempotent run 2)"
  banner "$CURRENT_STEP"
  (
    cd "$ROOT_DIR/backend"
    cargo run --locked -p soocify-cli -- migrate
    cargo run --locked -p soocify-cli -- migrate
  )
  mark_pass "$CURRENT_STEP"

  CURRENT_STEP="Live DB: soocify-cli seed (run 1 & idempotent run 2)"
  banner "$CURRENT_STEP"
  (
    cd "$ROOT_DIR/backend"
    cargo run --locked -p soocify-cli -- seed
    cargo run --locked -p soocify-cli -- seed
  )
  mark_pass "$CURRENT_STEP"

  CURRENT_STEP="Live DB: Rust API E2E tests (api_e2e)"
  banner "$CURRENT_STEP"
  (
    cd "$ROOT_DIR/backend"
    cargo test --workspace --locked --test api_e2e -- --ignored --test-threads=1
  )
  mark_pass "$CURRENT_STEP"
fi

# ---------------------------------------------------------------------------
# 5. Optional Playwright browser E2E checks (--e2e)
# ---------------------------------------------------------------------------
if [ "$RUN_E2E" -eq 1 ]; then
  CURRENT_STEP="Browser E2E: yarn test:e2e (Playwright)"
  banner "$CURRENT_STEP"
  (cd "$ROOT_DIR/frontend" && yarn test:e2e)
  mark_pass "$CURRENT_STEP"
fi

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
printf '\n============================================================\n'
printf 'ALL CHECKS PASSED (%d step(s))\n' "${#PASSED_STEPS[@]}"
printf '============================================================\n'
if [ "${#PASSED_STEPS[@]}" -gt 0 ]; then
  for step in "${PASSED_STEPS[@]}"; do
    printf '  ✓ %s\n' "$step"
  done
fi
if [ "$SKIP_BUILD" -eq 1 ]; then
  printf '  - Frontend build skipped (--skip-build)\n'
fi
if [ "$RUN_LIVE_DB" -eq 0 ]; then
  printf '\nTip: pass --live-db to also run migrate (x2), seed (x2), and Rust api_e2e tests against PostgreSQL.\n'
fi
if [ "$RUN_E2E" -eq 0 ]; then
  printf 'Tip: pass --e2e to also run Playwright browser end-to-end tests.\n'
fi
