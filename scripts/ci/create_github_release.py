#!/usr/bin/env python3
"""Create one provider-enforced immutable GitHub release through a hidden draft transaction."""

from __future__ import annotations

import argparse
import glob
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

_REPOSITORY_PART = re.compile(r"^[A-Za-z0-9_.-]+$")
_MAX_ERROR_BODY_BYTES = 16_384
_MAX_SUCCESS_BODY_BYTES = 1_048_576
_GITHUB_API_VERSION = "2026-03-10"


class ReleaseCreationError(RuntimeError):
    """GitHub did not create the release or one of its new assets."""


class _RejectRedirectHandler(HTTPRedirectHandler):
    """Keep every authenticated request bound to its validated GitHub URL."""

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


def _validate_api_url(api_url: str) -> tuple[str, str]:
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
    return api_url.rstrip("/"), parsed.netloc


def _repository_url(api_url: str, repository: str) -> tuple[str, str]:
    parts = repository.split("/")
    if len(parts) != 2 or not all(_REPOSITORY_PART.fullmatch(part) for part in parts):
        raise ValueError("repository must be an owner/name pair")

    base, api_host = _validate_api_url(api_url)
    owner, name = parts
    return f"{base}/repos/{quote(owner, safe='')}/{quote(name, safe='')}", api_host


def _response_body(response: Any, limit: int) -> bytes:
    body = response.read(limit + 1)
    if len(body) > limit:
        raise ReleaseCreationError("GitHub response exceeded the permitted size")
    return body


def _provider_error_message(body: bytes) -> str:
    try:
        document = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return ""
    if not isinstance(document, dict) or not isinstance(document.get("message"), str):
        return ""
    return f": {document['message'][:500]}"


def _open(
    request: Request,
    *,
    expected_status: int,
    operation: str,
    opener: Callable[..., Any],
) -> bytes:
    try:
        response = opener(request, timeout=60)
    except HTTPError as exc:
        try:
            details = _provider_error_message(exc.read(_MAX_ERROR_BODY_BYTES))
        finally:
            exc.close()
        if exc.code == 422:
            raise ReleaseCreationError(
                f"{operation} failed with HTTP 422{details}; an existing release or asset is never updated or replaced"
            ) from exc
        raise ReleaseCreationError(f"{operation} failed with HTTP {exc.code}{details}") from exc
    except (TimeoutError, URLError) as exc:
        raise ReleaseCreationError(f"{operation} failed with a network transport error") from exc

    try:
        body = _response_body(response, _MAX_SUCCESS_BODY_BYTES)
        if response.status != expected_status:
            details = _provider_error_message(body)
            raise ReleaseCreationError(f"{operation} failed with HTTP {response.status}{details}")
        return body
    finally:
        response.close()


def _validate_assets(assets: Sequence[Path]) -> list[Path]:
    if not assets:
        raise ValueError("at least one release asset is required")

    validated: list[Path] = []
    names: set[str] = set()
    for candidate in assets:
        path = Path(candidate)
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"release asset must be a regular, non-symlink file: {path}")
        if path.name in names:
            raise ValueError(f"release asset names must be unique: {path.name}")
        names.add(path.name)
        validated.append(path)
    return sorted(validated, key=lambda path: path.name)


def _validated_upload_url(
    upload_url: str,
    *,
    api_host: str,
    repository: str,
    release_id: int,
) -> str:
    base = upload_url.split("{", maxsplit=1)[0]
    parsed = urlsplit(base)
    expected_host = "uploads.github.com" if api_host == "api.github.com" else api_host
    owner, name = repository.split("/")
    expected_path_suffix = f"/repos/{quote(owner, safe='')}/{quote(name, safe='')}/releases/{release_id}/assets"
    path_is_bound = (
        parsed.path == expected_path_suffix
        if api_host == "api.github.com"
        else parsed.path.endswith(expected_path_suffix)
    )
    if (
        parsed.scheme != "https"
        or parsed.netloc != expected_host
        or not path_is_bound
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise ReleaseCreationError("GitHub returned an untrusted release asset upload URL")
    return base


def _decode_json_object(body: bytes, *, operation: str) -> dict[str, Any]:
    try:
        document = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ReleaseCreationError(f"GitHub {operation} response was malformed") from exc
    if not isinstance(document, dict):
        raise ReleaseCreationError(f"GitHub {operation} response was malformed")
    return document


def _decode_json_array(body: bytes, *, operation: str) -> list[Any]:
    try:
        document = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ReleaseCreationError(f"GitHub {operation} response was malformed") from exc
    if not isinstance(document, list):
        raise ReleaseCreationError(f"GitHub {operation} response was malformed")
    return document


def _validate_asset_record(
    record: Any,
    *,
    repository_url: str,
    expected_name: str,
    expected_size: int,
    expected_digest: str,
    expected_id: int | None,
) -> int:
    if not isinstance(record, dict):
        raise ReleaseCreationError("GitHub release response contained a malformed asset")
    asset_id = record.get("id")
    if type(asset_id) is not int or asset_id <= 0:
        raise ReleaseCreationError("GitHub release response contained an invalid asset identity")
    if expected_id is not None and asset_id != expected_id:
        raise ReleaseCreationError("GitHub release response changed an uploaded asset identity")
    if (
        record.get("name") != expected_name
        or record.get("url") != f"{repository_url}/releases/assets/{asset_id}"
        or record.get("state") != "uploaded"
        or record.get("size") != expected_size
        or record.get("digest") != expected_digest
    ):
        raise ReleaseCreationError("GitHub release response did not preserve the exact uploaded asset")
    return asset_id


def _validate_release_identity(
    body: bytes,
    *,
    operation: str,
    repository_url: str,
    release_id: int,
    tag: str,
    name: str,
    release_body: str,
    prerelease: bool,
    target_commitish: str | None,
    draft: bool,
    immutable: bool | None = None,
) -> dict[str, Any]:
    document = _decode_json_object(body, operation=operation)
    exact_release_url = f"{repository_url}/releases/{release_id}"
    if (
        document.get("url") != exact_release_url
        or document.get("assets_url") != f"{exact_release_url}/assets"
        or document.get("id") != release_id
        or document.get("tag_name") != tag
        or document.get("name") != name
        or document.get("body") != release_body
        or document.get("prerelease") is not prerelease
        or (target_commitish is not None and document.get("target_commitish") != target_commitish)
        or document.get("draft") is not draft
        or (immutable is not None and document.get("immutable") is not immutable)
    ):
        raise ReleaseCreationError(
            f"GitHub {operation} response did not match the exact repository, release identity, metadata, and state"
        )
    return document


def _require_immutable_releases(
    *,
    repository_url: str,
    settings_token: str,
    opener: Callable[..., Any],
) -> None:
    """Require provider-enforced immutable releases before creating any draft."""
    if not settings_token:
        raise ReleaseCreationError("GitHub immutable-releases settings token is unavailable")
    settings_request = Request(
        f"{repository_url}/immutable-releases",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {settings_token}",
            "X-GitHub-Api-Version": _GITHUB_API_VERSION,
            "User-Agent": "creedspace-immutable-release-gate",
        },
        method="GET",
    )
    settings_body = _open(
        settings_request,
        expected_status=200,
        operation="immutable-releases provider preflight",
        opener=opener,
    )
    settings = _decode_json_object(settings_body, operation="immutable-releases preflight")
    if settings.get("enabled") is not True:
        raise ReleaseCreationError("GitHub immutable releases are not enabled for the target repository")


def _validate_paginated_assets(
    *,
    assets_url: str,
    headers: dict[str, str],
    repository_url: str,
    expected_assets: dict[str, tuple[int | None, int, str]],
    operation: str,
    opener: Callable[..., Any],
) -> None:
    seen: set[str] = set()
    seen_ids: set[int] = set()
    page = 1
    while True:
        query = urlencode({"per_page": 100, "page": page})
        request = Request(f"{assets_url}?{query}", headers=headers, method="GET")
        body = _open(
            request,
            expected_status=200,
            operation=f"{operation} asset page {page}",
            opener=opener,
        )
        records = _decode_json_array(body, operation=f"{operation} asset page {page}")
        if len(records) > 100:
            raise ReleaseCreationError(f"GitHub {operation} returned an oversized release asset page")
        for record in records:
            if not isinstance(record, dict) or not isinstance(record.get("name"), str):
                raise ReleaseCreationError(f"GitHub {operation} response contained a malformed asset")
            asset_name = record["name"]
            if asset_name in seen or asset_name not in expected_assets:
                raise ReleaseCreationError(f"GitHub {operation} response did not contain the exact release asset set")
            expected_id, expected_size, expected_digest = expected_assets[asset_name]
            asset_id = _validate_asset_record(
                record,
                repository_url=repository_url,
                expected_name=asset_name,
                expected_size=expected_size,
                expected_digest=expected_digest,
                expected_id=expected_id,
            )
            if asset_id in seen_ids:
                raise ReleaseCreationError(
                    f"GitHub {operation} response reused one identity for multiple release assets"
                )
            seen_ids.add(asset_id)
            seen.add(asset_name)
        if len(records) < 100:
            break
        page += 1
    if seen != set(expected_assets):
        raise ReleaseCreationError(f"GitHub {operation} response did not contain the exact release asset set")


def _lookup_release_by_tag(
    *,
    repository_url: str,
    tag: str,
    headers: dict[str, str],
    opener: Callable[..., Any],
) -> bytes | None:
    """Return the existing release body, or None only for an authoritative 404."""
    request = Request(
        f"{repository_url}/releases/tags/{quote(tag, safe='')}",
        headers=headers,
        method="GET",
    )
    try:
        response = opener(request, timeout=60)
    except HTTPError as exc:
        try:
            details = _provider_error_message(exc.read(_MAX_ERROR_BODY_BYTES))
        finally:
            exc.close()
        if exc.code == 404:
            return None
        raise ReleaseCreationError(
            f"lookup existing release for tag {tag} failed with HTTP {exc.code}{details}"
        ) from exc
    except (TimeoutError, URLError) as exc:
        raise ReleaseCreationError(
            f"lookup existing release for tag {tag} failed with a network transport error"
        ) from exc

    try:
        body = _response_body(response, _MAX_SUCCESS_BODY_BYTES)
        if response.status == 404:
            return None
        if response.status != 200:
            details = _provider_error_message(body)
            raise ReleaseCreationError(
                f"lookup existing release for tag {tag} failed with HTTP {response.status}{details}"
            )
        return body
    finally:
        response.close()


def _expected_local_assets(asset_paths: Sequence[Path]) -> dict[str, tuple[None, int, str]]:
    expected: dict[str, tuple[None, int, str]] = {}
    for path in asset_paths:
        with path.open("rb") as asset:
            size = os.fstat(asset.fileno()).st_size
            digest = f"sha256:{hashlib.file_digest(asset, 'sha256').hexdigest()}"
        expected[path.name] = (None, size, digest)
    return expected


def _recover_existing_immutable_release(
    *,
    repository_url: str,
    tag: str,
    target_commitish: str | None,
    name: str,
    body: str,
    prerelease: bool,
    headers: dict[str, str],
    expected_assets: dict[str, tuple[None, int, str]],
    opener: Callable[..., Any],
) -> int | None:
    """Accept only an exact provider-immutable release left by this transaction."""
    existing_body = _lookup_release_by_tag(
        repository_url=repository_url,
        tag=tag,
        headers=headers,
        opener=opener,
    )
    if existing_body is None:
        return None

    existing = _decode_json_object(existing_body, operation="existing release recovery")
    release_id = existing.get("id")
    if type(release_id) is not int or release_id <= 0:
        raise ReleaseCreationError("GitHub existing release recovery response had invalid identity")
    _validate_release_identity(
        existing_body,
        operation="existing release recovery",
        repository_url=repository_url,
        release_id=release_id,
        tag=tag,
        name=name,
        release_body=body,
        prerelease=prerelease,
        target_commitish=target_commitish,
        draft=False,
        immutable=True,
    )
    _validate_paginated_assets(
        assets_url=f"{repository_url}/releases/{release_id}/assets",
        headers=headers,
        repository_url=repository_url,
        expected_assets=expected_assets,
        operation="existing immutable release recovery",
        opener=opener,
    )
    return release_id


def _revalidate_publication(repository: str, tag: str, commit: str | None) -> None:
    if (
        repository != "Creed-Space/creedspace-mcp-server"
        or tag != "mcp-v2.0.1"
        or not commit
        or os.environ.get("GITHUB_SHA") != commit
        or os.environ.get("GITHUB_REF_PROTECTED") != "true"
    ):
        raise ReleaseCreationError("Public release context changed")
    # Keep the immutable-settings reader out of all subprocesses.
    env = {k: v for k, v in os.environ.items() if k in {"GH_TOKEN", "PATH", "HOME", "MCP_GRANT_APP_ID",
           "MCP_SOURCE_WORKFLOW_IDENTITY"} or k.startswith("GITHUB_")}
    try:
        head = subprocess.check_output(
            ["gh", "api", "--method", "GET", f"repos/{repository}/branches/main", "--jq",
             "select(.protected == true) | .commit.sha"], env=env, timeout=30, text=True,
        ).strip()
        if head != commit:
            raise ReleaseCreationError("Protected main changed")
        subprocess.run(["bash", "scripts/ci/verify_public_release_eligibility.sh", repository, commit],
                       check=True, env=env, timeout=80)
        subprocess.run([sys.executable, "-I", ".github/release/verify_grant.py", "--stage", "release", "--now"],
                       check=True, env=env, timeout=80)
    except subprocess.SubprocessError as exc:
        raise ReleaseCreationError("Final release authorization failed") from exc


def create_github_release(
    *,
    api_url: str,
    repository: str,
    token: str,
    settings_token: str,
    tag: str,
    target_commitish: str | None,
    name: str,
    body: str,
    prerelease: bool,
    generate_release_notes: bool,
    assets: Sequence[Path],
    opener: Callable[..., Any] | None = None,
) -> int:
    """Require provider immutability, then verify and publish one exact hidden draft."""
    if not token:
        raise ReleaseCreationError("GitHub release token is unavailable")
    for field_name, value in (("tag", tag), ("release name", name)):
        if not value or any(character in value for character in "\r\n\0"):
            raise ValueError(f"{field_name} must be non-empty and contain no control characters")
    if target_commitish is not None and (
        not target_commitish or any(character in target_commitish for character in "\r\n\0")
    ):
        raise ValueError("target commitish must be non-empty and contain no control characters")

    asset_paths = _validate_assets(assets)
    repository_url, api_host = _repository_url(api_url, repository)
    release_payload: dict[str, object] = {
        "tag_name": tag,
        "name": name,
        "body": body,
        "draft": True,
        "prerelease": prerelease,
        "generate_release_notes": generate_release_notes,
    }
    if target_commitish is not None:
        release_payload["target_commitish"] = target_commitish
    payload = json.dumps(release_payload).encode("utf-8")
    headers = {
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": _GITHUB_API_VERSION,
        "User-Agent": "creedspace-create-only-release",
    }
    create_request = Request(
        f"{repository_url}/releases",
        data=payload,
        headers={**headers, "Content-Type": "application/json"},
        method="POST",
    )
    active_opener = opener or build_opener(_RejectRedirectHandler()).open
    _require_immutable_releases(
        repository_url=repository_url,
        settings_token=settings_token,
        opener=active_opener,
    )
    expected_local_assets = _expected_local_assets(asset_paths)
    recovered_release_id = _recover_existing_immutable_release(
        repository_url=repository_url,
        tag=tag,
        target_commitish=target_commitish,
        name=name,
        body=body,
        prerelease=prerelease,
        headers=headers,
        expected_assets=expected_local_assets,
        opener=active_opener,
    )
    if recovered_release_id is not None:
        return recovered_release_id

    created_body = _open(
        create_request,
        expected_status=201,
        operation=f"create-only release for {repository}@{tag}",
        opener=active_opener,
    )
    created = _decode_json_object(created_body, operation="create-release")
    release_id = created.get("id")
    upload_url = created.get("upload_url")
    if type(release_id) is not int or release_id <= 0 or not isinstance(upload_url, str):
        raise ReleaseCreationError("GitHub create-release response had invalid release identity")
    created_document = _validate_release_identity(
        created_body,
        operation="create-release",
        repository_url=repository_url,
        release_id=release_id,
        tag=tag,
        name=name,
        release_body=body,
        prerelease=prerelease,
        target_commitish=target_commitish,
        draft=True,
    )
    if created_document.get("assets") != []:
        raise ReleaseCreationError("GitHub create-release response did not contain an empty draft asset set")

    upload_base = _validated_upload_url(
        upload_url,
        api_host=api_host,
        repository=repository,
        release_id=release_id,
    )
    uploaded_assets: dict[str, tuple[int, int, str]] = {}
    for path in asset_paths:
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        query = urlencode({"name": path.name})
        with path.open("rb") as asset:
            asset_size = os.fstat(asset.fileno()).st_size
            asset_digest = f"sha256:{hashlib.file_digest(asset, 'sha256').hexdigest()}"
            asset.seek(0)
            upload_request = Request(
                f"{upload_base}?{query}",
                data=asset,
                headers={
                    **headers,
                    "Content-Type": content_type,
                    "Content-Length": str(asset_size),
                },
                method="POST",
            )
            uploaded_body = _open(
                upload_request,
                expected_status=201,
                operation=f"create-only upload for release asset {path.name}",
                opener=active_opener,
            )
        asset_id = _validate_asset_record(
            _decode_json_object(uploaded_body, operation=f"upload for {path.name}"),
            repository_url=repository_url,
            expected_name=path.name,
            expected_size=asset_size,
            expected_digest=asset_digest,
            expected_id=None,
        )
        if asset_id in {identity for identity, _size, _digest in uploaded_assets.values()}:
            raise ReleaseCreationError("GitHub assigned the same identity to multiple release assets")
        uploaded_assets[path.name] = (asset_id, asset_size, asset_digest)

    exact_release_url = f"{repository_url}/releases/{release_id}"
    verify_request = Request(exact_release_url, headers=headers, method="GET")
    verified_body = _open(
        verify_request,
        expected_status=200,
        operation=f"verify exact draft release {repository}@{tag}",
        opener=active_opener,
    )
    _validate_release_identity(
        verified_body,
        operation="draft verification",
        repository_url=repository_url,
        release_id=release_id,
        tag=tag,
        name=name,
        release_body=body,
        prerelease=prerelease,
        target_commitish=target_commitish,
        draft=True,
    )
    exact_assets_url = f"{exact_release_url}/assets"
    _validate_paginated_assets(
        assets_url=exact_assets_url,
        headers=headers,
        repository_url=repository_url,
        expected_assets=uploaded_assets,
        operation="draft verification",
        opener=active_opener,
    )

    _require_immutable_releases(
        repository_url=repository_url,
        settings_token=settings_token,
        opener=active_opener,
    )
    _revalidate_publication(repository, tag, target_commitish)
    publish_request = Request(
        exact_release_url,
        data=json.dumps({"draft": False}).encode("utf-8"),
        headers={**headers, "Content-Type": "application/json"},
        method="PATCH",
    )
    try:
        published_body = _open(
            publish_request,
            expected_status=200,
            operation=f"publish exact verified draft release {repository}@{tag}",
            opener=active_opener,
        )
    except ReleaseCreationError as exc:
        recovered_release_id = _recover_existing_immutable_release(
            repository_url=repository_url,
            tag=tag,
            target_commitish=target_commitish,
            name=name,
            body=body,
            prerelease=prerelease,
            headers=headers,
            expected_assets=expected_local_assets,
            opener=active_opener,
        )
        if recovered_release_id is None:
            raise exc
        if recovered_release_id != release_id:
            raise ReleaseCreationError("GitHub publication recovery returned a different release identity") from exc
        return recovered_release_id
    _validate_release_identity(
        published_body,
        operation="publication",
        repository_url=repository_url,
        release_id=release_id,
        tag=tag,
        name=name,
        release_body=body,
        prerelease=prerelease,
        target_commitish=target_commitish,
        draft=False,
        immutable=True,
    )
    published_readback_request = Request(exact_release_url, headers=headers, method="GET")
    published_readback_body = _open(
        published_readback_request,
        expected_status=200,
        operation=f"read back immutable published release {repository}@{tag}",
        opener=active_opener,
    )
    _validate_release_identity(
        published_readback_body,
        operation="published release readback",
        repository_url=repository_url,
        release_id=release_id,
        tag=tag,
        name=name,
        release_body=body,
        prerelease=prerelease,
        target_commitish=target_commitish,
        draft=False,
        immutable=True,
    )
    _validate_paginated_assets(
        assets_url=exact_assets_url,
        headers=headers,
        repository_url=repository_url,
        expected_assets=uploaded_assets,
        operation="published release verification",
        opener=active_opener,
    )
    return release_id


def _expand_asset_globs(patterns: Sequence[str]) -> list[Path]:
    assets: list[Path] = []
    for pattern in patterns:
        matches = [Path(path) for path in glob.glob(pattern)]
        if not matches:
            raise ValueError(f"release asset pattern matched no files: {pattern}")
        assets.extend(matches)
    return assets


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--target-commitish")
    parser.add_argument("--name", required=True)
    parser.add_argument("--body-path", type=Path)
    parser.add_argument("--prerelease", action="store_true")
    parser.add_argument("--generate-release-notes", action="store_true")
    parser.add_argument("--asset-glob", action="append", required=True)
    args = parser.parse_args()

    try:
        body = args.body_path.read_text(encoding="utf-8") if args.body_path else ""
        release_id = create_github_release(
            api_url=os.environ.get("GITHUB_API_URL", "https://api.github.com"),
            repository=args.repository,
            token=os.environ.get("GH_TOKEN", ""),
            settings_token=os.environ.get("GH_IMMUTABLE_RELEASES_TOKEN", ""),
            tag=args.tag,
            target_commitish=args.target_commitish,
            name=args.name,
            body=body,
            prerelease=args.prerelease,
            generate_release_notes=args.generate_release_notes,
            assets=_expand_asset_globs(args.asset_glob),
        )
    except (OSError, ReleaseCreationError, ValueError) as exc:
        print(f"::error::{exc}")
        return 1

    print(f"Published provider-enforced immutable GitHub release {release_id} after exact hidden-draft verification.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
