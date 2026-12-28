#!/usr/bin/env bash
# One-time GitHub setup for the repository: branch rules, merge settings, the
# approval gate for fork workflows, and labels. Needs the GitHub CLI, logged in
# as a repository admin.
#
#   ./scripts/setup-github.sh owner/repo
set -euo pipefail

REPO="${1:?Usage: $0 owner/repo}"
cd "$(dirname "$0")/.."

echo "Merge settings: squash only, delete branches after merge"
gh api -X PATCH "repos/$REPO" \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -F delete_branch_on_merge=true -F allow_auto_merge=true \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY >/dev/null

echo "Branch ruleset for the default branch"
existing=$(gh api "repos/$REPO/rulesets" --jq '.[] | select(.name=="Protect main") | .id' || true)
if [ -n "$existing" ]; then
  gh api -X PUT "repos/$REPO/rulesets/$existing" --input .github/rulesets/main.json >/dev/null
else
  gh api -X POST "repos/$REPO/rulesets" --input .github/rulesets/main.json >/dev/null
fi

echo "Tag ruleset for release tags (v*)"
existing_tag=$(gh api "repos/$REPO/rulesets" --jq '.[] | select(.name=="Protect release tags") | .id' || true)
if [ -n "$existing_tag" ]; then
  gh api -X PUT "repos/$REPO/rulesets/$existing_tag" --input .github/rulesets/tags.json >/dev/null
else
  gh api -X POST "repos/$REPO/rulesets" --input .github/rulesets/tags.json >/dev/null
fi

echo "Fork PRs from first-time contributors need a maintainer's approval before workflows run"
gh api -X PUT "repos/$REPO/actions/permissions/fork-pr-contributor-approval" \
  -f approval_policy=first_time_contributors >/dev/null \
  || echo "  (could not set; choose it under Settings → Actions → General)"

echo "Actions: read-only token by default"
gh api -X PUT "repos/$REPO/actions/permissions/workflow" \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false >/dev/null

echo "Security: secret scanning with push protection, Dependabot alerts"
gh api -X PATCH "repos/$REPO" --input - >/dev/null <<'JSON' || echo "  (enable under Settings → Code security)"
{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}
JSON
gh api -X PUT "repos/$REPO/vulnerability-alerts" >/dev/null || true

echo "Labels"
while IFS='|' read -r name color desc; do
  gh label create "$name" --repo "$REPO" --color "$color" --description "$desc" --force >/dev/null
done <<'LABELS'
bug|d73a4a|Something is not working
enhancement|a2eeef|New feature or improvement
triage|fbca04|Needs a maintainer to look at it
good first issue|7057ff|Good for newcomers
help wanted|008672|Extra attention is welcome
security|b60205|Security related
dependencies|0366d6|Dependency updates
LABELS

echo "Done. Remember to add the ANTHROPIC_API_KEY secret for AI reviews:"
echo "  gh secret set ANTHROPIC_API_KEY --repo $REPO"
