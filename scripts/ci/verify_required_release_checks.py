#!/usr/bin/env python3
"""Verify exact, trusted, pagination-complete GitHub release checks."""

from __future__ import annotations

import argparse
import json
import re
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

REQUIRED_CHECK_PROVENANCE: Mapping[str, tuple[str, frozenset[str], str]] = {
    "test (20.x)": (".github/workflows/ci.yml", frozenset({"push"}), "main"),
    "test (22.x)": (".github/workflows/ci.yml", frozenset({"push"}), "main"),
    "Distribution integrity": (".github/workflows/ci.yml", frozenset({"push"}), "main"),
}
REQUIRED_CHECK_NAMES = frozenset(REQUIRED_CHECK_PROVENANCE)
GITHUB_ACTIONS_APP_SLUG = "github-actions"
SHA_PATTERN = re.compile(r"^[0-9a-f]{40}$")
REPOSITORY_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")


class ReleaseCheckError(ValueError):
    """The required-check response cannot attest this exact release."""


def _require_mapping(value: Any, label: str) -> Mapping[str, Any]:
    if not isinstance(value, dict):
        raise ReleaseCheckError(f"{label} must be an object")
    return value


def _pagination_rows(pages: Any, *, row_key: str, label: str) -> list[Mapping[str, Any]]:
    if not isinstance(pages, list) or not pages:
        raise ReleaseCheckError(f"{label} response must contain at least one page")

    expected_total: int | None = None
    rows: list[Mapping[str, Any]] = []
    for page_index, raw_page in enumerate(pages, 1):
        page = _require_mapping(raw_page, f"{label} page {page_index}")
        total_count = page.get("total_count")
        if type(total_count) is not int or total_count < 0:
            raise ReleaseCheckError(f"{label} page {page_index} has an invalid total_count")
        if expected_total is None:
            expected_total = total_count
        elif total_count != expected_total:
            raise ReleaseCheckError(f"{label} total_count changed across pages")

        raw_rows = page.get(row_key)
        if not isinstance(raw_rows, list):
            raise ReleaseCheckError(f"{label} page {page_index} {row_key} must be a list")
        rows.extend(_require_mapping(row, f"{label} page {page_index} {row_key} row") for row in raw_rows)

    if expected_total != len(rows):
        raise ReleaseCheckError(
            f"paginated {label} response is incomplete: expected {expected_total}, received {len(rows)}"
        )
    return rows


def _extract_actions_run_id(details_url: Any, *, expected_repository: str, check_name: str) -> int:
    if not isinstance(details_url, str):
        raise ReleaseCheckError(f"required check {check_name} has an untrusted details URL")
    pattern = re.compile(
        rf"^https://github\.com/{re.escape(expected_repository)}/actions/runs/"
        r"([1-9][0-9]*)(?:/job/[1-9][0-9]*)?/?$"
    )
    match = pattern.fullmatch(details_url)
    if match is None:
        raise ReleaseCheckError(f"required check {check_name} has an untrusted details URL")
    return int(match.group(1))


def _validate_required_check_provenance(
    row: Mapping[str, Any],
    workflow_runs: Mapping[int, Mapping[str, Any]],
    *,
    check_name: str,
    expected_repository: str,
    trusted_app_id: int,
) -> Mapping[str, Any]:
    """Return the exact trusted workflow run for one same-name candidate."""
    app = _require_mapping(row.get("app"), f"required check {check_name} app")
    if app.get("id") != trusted_app_id or app.get("slug") != GITHUB_ACTIONS_APP_SLUG:
        raise ReleaseCheckError(f"required check {check_name} has an untrusted producer")

    run_id = _extract_actions_run_id(
        row.get("details_url"),
        expected_repository=expected_repository,
        check_name=check_name,
    )
    workflow_run = workflow_runs.get(run_id)
    if workflow_run is None:
        raise ReleaseCheckError(
            f"required check {check_name} references workflow run {run_id} absent from the complete response"
        )

    check_suite = _require_mapping(row.get("check_suite"), f"required check {check_name} suite")
    check_suite_id = check_suite.get("id")
    if type(check_suite_id) is not int or check_suite_id <= 0:
        raise ReleaseCheckError(f"required check {check_name} has an invalid check suite")
    if workflow_run.get("check_suite_id") != check_suite_id:
        raise ReleaseCheckError(f"required check {check_name} is bound to the wrong workflow run")

    expected_workflow_path, allowed_events, expected_branch = REQUIRED_CHECK_PROVENANCE[check_name]
    workflow_path = workflow_run.get("path")
    trusted_workflow_paths = {
        expected_workflow_path,
        f"{expected_workflow_path}@{expected_branch}",
        f"{expected_workflow_path}@refs/heads/{expected_branch}",
    }
    if workflow_path not in trusted_workflow_paths:
        raise ReleaseCheckError(f"required check {check_name} came from an unexpected workflow")
    if workflow_run.get("event") not in allowed_events:
        raise ReleaseCheckError(f"required check {check_name} came from a disallowed workflow event")
    if workflow_run.get("head_branch") != expected_branch:
        raise ReleaseCheckError(f"required check {check_name} came from an unexpected branch")
    return workflow_run


def verify_required_release_checks(
    check_pages: Any,
    workflow_run_pages: Any,
    *,
    expected_sha: str,
    expected_repository: str,
    trusted_app_id: int,
) -> dict[str, int]:
    """Return check IDs after binding each check to its trusted workflow run."""
    if SHA_PATTERN.fullmatch(expected_sha) is None:
        raise ReleaseCheckError("expected SHA must be exactly 40 lowercase hexadecimal characters")
    if REPOSITORY_PATTERN.fullmatch(expected_repository) is None:
        raise ReleaseCheckError("expected repository must be exactly owner/name")
    if type(trusted_app_id) is not int or trusted_app_id <= 0:
        raise ReleaseCheckError("trusted app ID must be a positive integer")

    workflow_rows = _pagination_rows(
        workflow_run_pages,
        row_key="workflow_runs",
        label="workflow-run",
    )
    workflow_runs: dict[int, Mapping[str, Any]] = {}
    expected_api_prefix = f"https://api.github.com/repos/{expected_repository}/actions/runs/"
    expected_html_prefix = f"https://github.com/{expected_repository}/actions/runs/"
    for row in workflow_rows:
        run_id = row.get("id")
        if type(run_id) is not int or run_id <= 0:
            raise ReleaseCheckError("workflow run has an invalid ID")
        if run_id in workflow_runs:
            raise ReleaseCheckError(f"duplicate workflow-run ID: {run_id}")
        if row.get("head_sha") != expected_sha:
            raise ReleaseCheckError(f"workflow run {run_id} is bound to the wrong SHA")

        repository = _require_mapping(row.get("repository"), f"workflow run {run_id} repository")
        head_repository = _require_mapping(
            row.get("head_repository"),
            f"workflow run {run_id} head repository",
        )
        if repository.get("full_name") != expected_repository:
            raise ReleaseCheckError(f"workflow run {run_id} is bound to the wrong repository")
        if head_repository.get("full_name") != expected_repository:
            raise ReleaseCheckError(f"workflow run {run_id} has an untrusted head repository")
        if row.get("url") != f"{expected_api_prefix}{run_id}":
            raise ReleaseCheckError(f"workflow run {run_id} has an untrusted API URL")
        if row.get("html_url") != f"{expected_html_prefix}{run_id}":
            raise ReleaseCheckError(f"workflow run {run_id} has an untrusted HTML URL")
        workflow_runs[run_id] = row

    check_rows = _pagination_rows(check_pages, row_key="check_runs", label="check-run")

    seen_ids: set[int] = set()
    candidates: dict[str, list[tuple[Mapping[str, Any], Mapping[str, Any]]]] = {
        name: [] for name in REQUIRED_CHECK_NAMES
    }
    rejected_candidates: dict[str, list[ReleaseCheckError]] = {name: [] for name in REQUIRED_CHECK_NAMES}
    for row in check_rows:
        check_id = row.get("id")
        if type(check_id) is not int or check_id <= 0:
            raise ReleaseCheckError("check run has an invalid ID")
        if check_id in seen_ids:
            raise ReleaseCheckError(f"duplicate check-run ID: {check_id}")
        seen_ids.add(check_id)

        head_sha = row.get("head_sha")
        if head_sha != expected_sha:
            raise ReleaseCheckError(f"check run {check_id} is bound to the wrong SHA")

        name = row.get("name")
        if not isinstance(name, str) or not name:
            raise ReleaseCheckError(f"check run {check_id} has an invalid name")
        if name not in REQUIRED_CHECK_NAMES:
            continue
        try:
            workflow_run = _validate_required_check_provenance(
                row,
                workflow_runs,
                check_name=name,
                expected_repository=expected_repository,
                trusted_app_id=trusted_app_id,
            )
        except ReleaseCheckError as exc:
            rejected_candidates[name].append(exc)
            continue
        candidates[name].append((row, workflow_run))

    required: dict[str, int] = {}
    for name in sorted(REQUIRED_CHECK_NAMES):
        trusted = candidates[name]
        if len(trusted) > 1:
            raise ReleaseCheckError(f"duplicate required check: {name}")
        if not trusted:
            rejected = rejected_candidates[name]
            if len(rejected) == 1:
                raise rejected[0]
            continue

        row, workflow_run = trusted[0]
        check_id = row["id"]
        if row.get("status") != "completed":
            raise ReleaseCheckError(f"required check {name} is not completed")
        if row.get("conclusion") != "success":
            raise ReleaseCheckError(f"required check {name} did not conclude success")
        if workflow_run.get("status") != "completed":
            raise ReleaseCheckError(f"required check {name} workflow run is not completed")
        if workflow_run.get("conclusion") != "success":
            raise ReleaseCheckError(f"required check {name} workflow run did not conclude success")
        required[name] = check_id

    missing = REQUIRED_CHECK_NAMES - required.keys()
    if missing:
        raise ReleaseCheckError(f"missing required checks: {', '.join(sorted(missing))}")
    return required


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--checks-file", type=Path, required=True)
    parser.add_argument("--workflow-runs-file", type=Path, required=True)
    parser.add_argument("--expected-sha", required=True)
    parser.add_argument("--expected-repository", required=True)
    parser.add_argument("--trusted-app-id", type=int, required=True)
    args = parser.parse_args(argv)

    try:
        check_pages = json.loads(args.checks_file.read_text(encoding="utf-8"))
        workflow_run_pages = json.loads(args.workflow_runs_file.read_text(encoding="utf-8"))
        verified = verify_required_release_checks(
            check_pages,
            workflow_run_pages,
            expected_sha=args.expected_sha,
            expected_repository=args.expected_repository,
            trusted_app_id=args.trusted_app_id,
        )
    except (OSError, json.JSONDecodeError, ReleaseCheckError) as exc:
        print(f"::error::{exc}")
        return 1

    names = ", ".join(f"{name}={verified[name]}" for name in sorted(verified))
    print(f"Verified trusted exact release checks: {names}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
