#!/usr/bin/env bash
#
# Bind one public release mutation to the repository's exact trusted checks.
# GH_TOKEN must have contents:read, actions:read, and checks:read.

set -euo pipefail
umask 077

if [ "$#" -ne 2 ]; then
  echo "usage: $0 OWNER/REPOSITORY EXPECTED_SHA" >&2
  exit 2
fi

repository=$1
expected_sha=$2
trusted_app_id=15368

if [[ ! "$repository" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "::error::Public release repository must be exactly owner/name"
  exit 1
fi
if [[ ! "$expected_sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::Public release SHA must be exactly 40 lowercase hexadecimal characters"
  exit 1
fi
if [ -z "${GH_TOKEN:-}" ]; then
  echo "::error::GitHub release-check token is unavailable"
  exit 1
fi

checks_file=$(mktemp)
workflow_runs_file=$(mktemp)
trap 'rm -f "$checks_file" "$workflow_runs_file"' EXIT

gh api --paginate --slurp \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2026-03-10" \
  "/repos/$repository/commits/$expected_sha/check-runs?filter=latest&per_page=100" \
  > "$checks_file"
gh api --paginate --slurp \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2026-03-10" \
  "/repos/$repository/actions/runs?head_sha=$expected_sha&per_page=100" \
  > "$workflow_runs_file"

python3 -I scripts/ci/verify_required_release_checks.py \
  --checks-file "$checks_file" \
  --workflow-runs-file "$workflow_runs_file" \
  --expected-sha "$expected_sha" \
  --expected-repository "$repository" \
  --trusted-app-id "$trusted_app_id"
