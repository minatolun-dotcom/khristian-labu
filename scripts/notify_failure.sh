#!/usr/bin/env bash
# Report a failed scheduled job as a GitHub issue assigned to the repository owner.
#
# Why an issue instead of relying on GitHub's workflow-failure email: that email
# arrived hours after the 2026-12-02 outage was already fixed. An assignment
# notification is immediate, and the issue keeps the latest failed run one click
# away until someone closes it.
#
# Usage: notify_failure.sh <title> <label> [detail]
# Required env: GH_TOKEN, GITHUB_REPOSITORY, RUN_URL
set -euo pipefail

title=${1:?usage: notify_failure.sh <title> <label> [detail]}
label=${2:?usage: notify_failure.sh <title> <label> [detail]}
detail=${3:-The scheduled job failed.}
repo=${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}
run_url=${RUN_URL:-}
owner=${ISSUE_ASSIGNEE:-${GITHUB_REPOSITORY_OWNER:-${repo%%/*}}}

# gh will not attach a label that does not exist yet; --force keeps this idempotent.
gh label create "$label" --repo "$repo" --force \
  --color B60205 --description "Automated backup failure" >/dev/null

existing=$(gh issue list --repo "$repo" --state open --label "$label" \
  --json number --jq '.[0].number // empty')

body="${detail}

Run: ${run_url}

This issue is updated by the scheduled workflow on every failure. Close it once
a run is green; the next failure opens a fresh one."

if [ -n "$existing" ]; then
  gh issue comment "$existing" --repo "$repo" --body "$body" >/dev/null
  echo "Updated open issue #$existing"
else
  url=$(gh issue create --repo "$repo" --title "$title" --body "$body" --label "$label")
  number=${url##*/}
  # Creation must not depend on assignment succeeding, but assignment is what
  # produces the immediate notification, so report it loudly when it fails.
  if ! gh issue edit "$number" --repo "$repo" --add-assignee "$owner" >/dev/null 2>&1; then
    echo "::warning::created issue #$number but could not assign it to $owner"
  fi
  echo "Opened issue #$number assigned to $owner"
fi
