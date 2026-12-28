#!/usr/bin/env python3
"""Fail closed unless a live GitHub tag resolves to one expected commit SHA."""

from __future__ import annotations

import argparse
import json
import os
import re
from collections.abc import Callable
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

_GITHUB_API_VERSION = "2026-03-10"
_MAX_RESPONSE_BYTES = 1_048_576
_REPOSITORY_PART = re.compile(r"^[A-Za-z0-9_.-]+$")
_SHA = re.compile(r"^[0-9a-f]{40}$")
_MAX_TAG_DEPTH = 8


class LiveTagError(RuntimeError):
    """The provider did not prove that the live tag matches the expected commit."""


class _RejectRedirectHandler(HTTPRedirectHandler):
    """Keep the authenticated request on the validated GitHub API origin."""

    def redirect_request(
        self,
        request: Request,
        file_pointer: Any,
        code: int,
        message: str,
        headers: Any,
        new_url: str,
    ) -> None:
        del request, file_pointer, code, message, headers, new_url
        return None


def _repository_url(api_url: str, repository: str) -> str:
    parsed = urlsplit(api_url)
    if (
        parsed.scheme != "https"
        or not parsed.netloc
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("GitHub API URL must be an HTTPS origin without credentials")
    parts = repository.split("/")
    if len(parts) != 2 or not all(_REPOSITORY_PART.fullmatch(part) for part in parts):
        raise ValueError("repository must be an owner/name pair")
    owner, name = parts
    return f"{api_url.rstrip('/')}/repos/{quote(owner, safe='')}/{quote(name, safe='')}"


def _request_json(
    url: str,
    *,
    token: str,
    operation: str,
    opener: Callable[..., Any],
) -> dict[str, Any]:
    request = Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": _GITHUB_API_VERSION,
            "User-Agent": "creedspace-live-tag-gate",
        },
        method="GET",
    )
    try:
        response = opener(request, timeout=60)
    except HTTPError as exc:
        status = exc.code
        exc.close()
        raise LiveTagError(f"GitHub {operation} failed with HTTP {status}") from exc
    except (TimeoutError, URLError) as exc:
        raise LiveTagError(f"GitHub {operation} failed with a network transport error") from exc

    try:
        body = response.read(_MAX_RESPONSE_BYTES + 1)
        if len(body) > _MAX_RESPONSE_BYTES:
            raise LiveTagError(f"GitHub {operation} response exceeded the permitted size")
        if response.status != 200:
            raise LiveTagError(f"GitHub {operation} failed with HTTP {response.status}")
    finally:
        response.close()

    try:
        document = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise LiveTagError(f"GitHub {operation} returned malformed JSON") from exc
    if not isinstance(document, dict):
        raise LiveTagError(f"GitHub {operation} returned malformed JSON")
    return document


def _validated_object(document: dict[str, Any], *, operation: str) -> tuple[str, str]:
    object_document = document.get("object")
    if not isinstance(object_document, dict):
        raise LiveTagError(f"GitHub {operation} returned a malformed Git object")
    object_type = object_document.get("type")
    object_sha = object_document.get("sha")
    if object_type not in {"commit", "tag"} or not isinstance(object_sha, str) or not _SHA.fullmatch(object_sha):
        raise LiveTagError(f"GitHub {operation} returned a malformed Git object")
    return object_type, object_sha


def resolve_live_tag_commit(
    *,
    api_url: str,
    repository: str,
    tag: str,
    token: str,
    opener: Callable[..., Any] | None = None,
) -> str:
    """Resolve a live lightweight or annotated tag to its final commit SHA."""
    if not token:
        raise LiveTagError("GitHub live-tag token is unavailable")
    if not tag or any(character in tag for character in "\r\n\0"):
        raise ValueError("tag must be non-empty and contain no control characters")

    repository_url = _repository_url(api_url, repository)
    active_opener = opener or build_opener(_RejectRedirectHandler()).open
    tag_ref = f"refs/tags/{tag}"
    reference = _request_json(
        f"{repository_url}/git/ref/tags/{quote(tag, safe='')}",
        token=token,
        operation=f"live tag lookup for {tag_ref}",
        opener=active_opener,
    )
    if reference.get("ref") != tag_ref:
        raise LiveTagError(f"GitHub live tag lookup did not return exact ref {tag_ref}")

    object_type, object_sha = _validated_object(reference, operation=f"live tag lookup for {tag_ref}")
    seen: set[str] = set()
    for _depth in range(_MAX_TAG_DEPTH):
        if object_type == "commit":
            return object_sha
        if object_sha in seen:
            raise LiveTagError(f"GitHub annotated tag chain for {tag_ref} contains a cycle")
        seen.add(object_sha)
        annotated_tag = _request_json(
            f"{repository_url}/git/tags/{object_sha}",
            token=token,
            operation=f"annotated tag lookup for {tag_ref}",
            opener=active_opener,
        )
        object_type, object_sha = _validated_object(
            annotated_tag,
            operation=f"annotated tag lookup for {tag_ref}",
        )
    raise LiveTagError(f"GitHub annotated tag chain for {tag_ref} exceeded {_MAX_TAG_DEPTH} objects")


def verify_live_tag(
    *,
    api_url: str,
    repository: str,
    tag: str,
    expected_sha: str,
    token: str,
    opener: Callable[..., Any] | None = None,
) -> str:
    """Require the live tag to resolve to exactly the expected commit SHA."""
    if not _SHA.fullmatch(expected_sha):
        raise ValueError("expected SHA must be exactly 40 lowercase hexadecimal characters")
    live_sha = resolve_live_tag_commit(
        api_url=api_url,
        repository=repository,
        tag=tag,
        token=token,
        opener=opener,
    )
    if live_sha != expected_sha:
        raise LiveTagError(f"live refs/tags/{tag} resolves to {live_sha}, expected immutable source {expected_sha}")
    return live_sha


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--expected-sha", required=True)
    args = parser.parse_args()

    try:
        resolved = verify_live_tag(
            api_url=os.environ.get("GITHUB_API_URL", "https://api.github.com"),
            repository=args.repository,
            tag=args.tag,
            expected_sha=args.expected_sha,
            token=os.environ.get("GH_TOKEN", ""),
        )
    except (LiveTagError, ValueError) as exc:
        print(f"::error::{exc}")
        return 1

    print(f"Confirmed live refs/tags/{args.tag} resolves to expected source {resolved}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
