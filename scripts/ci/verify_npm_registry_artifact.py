#!/usr/bin/env python3
"""Resolve and verify exact npm package bytes for idempotent release recovery."""

from __future__ import annotations

import argparse
import base64
import hashlib
import hmac
import json
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

_REGISTRY_ORIGIN = "https://registry.npmjs.org"
_MAX_METADATA_BYTES = 1_048_576
_MAX_ARTIFACT_BYTES = 33_554_432
_DEFAULT_ATTEMPTS = 12
_DEFAULT_DELAY_SECONDS = 5.0
_EXACT_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
_SCOPED_PACKAGE = re.compile(r"^@[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*$")


class RegistryVerificationError(RuntimeError):
    """The registry did not prove that it serves the expected immutable artifact."""


class _RegistryRetryableError(RegistryVerificationError):
    """A transport or server failure that may safely be retried."""


class _RejectRedirectHandler(HTTPRedirectHandler):
    """Refuse every redirect so a registry response cannot change authority."""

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


def _read_bounded(
    response: Any,
    *,
    limit: int,
    label: str,
    expected_size: int | None = None,
) -> bytes:
    declared = response.headers.get("Content-Length")
    if declared is not None:
        try:
            declared_size = int(declared)
        except ValueError as exc:
            raise RegistryVerificationError(f"{label} returned an invalid Content-Length") from exc
        if declared_size < 0 or declared_size > limit:
            raise RegistryVerificationError(f"{label} exceeded the permitted size")
        if expected_size is not None and declared_size != expected_size:
            raise RegistryVerificationError(f"{label} Content-Length does not match the local artifact")

    body = response.read(limit + 1)
    if len(body) > limit:
        raise RegistryVerificationError(f"{label} exceeded the permitted size")
    return body


def _request_bytes(
    url: str,
    *,
    accept: str,
    label: str,
    limit: int,
    opener: Callable[..., Any],
    expected_size: int | None = None,
) -> bytes | None:
    request = Request(
        url,
        headers={
            "Accept": accept,
            "User-Agent": "creedspace-exact-npm-readback",
        },
        method="GET",
    )
    try:
        response = opener(request, timeout=30)
    except HTTPError as exc:
        status = exc.code
        exc.close()
        if status == 404:
            return None
        if 500 <= status <= 599:
            raise _RegistryRetryableError(f"{label} failed with HTTP {status}") from exc
        raise RegistryVerificationError(f"{label} failed with HTTP {status}") from exc
    except (TimeoutError, URLError) as exc:
        raise _RegistryRetryableError(f"{label} failed with a network transport error") from exc

    try:
        if response.status != 200:
            if 500 <= response.status <= 599:
                raise _RegistryRetryableError(f"{label} failed with HTTP {response.status}")
            raise RegistryVerificationError(f"{label} failed with HTTP {response.status}")
        return _read_bounded(
            response,
            limit=limit,
            label=label,
            expected_size=expected_size,
        )
    finally:
        response.close()


def _metadata_document(body: bytes, *, package: str, version: str) -> dict[str, Any]:
    try:
        document = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RegistryVerificationError("npm version metadata was not valid JSON") from exc
    if not isinstance(document, dict):
        raise RegistryVerificationError("npm version metadata was not a JSON object")
    if document.get("name") != package or document.get("version") != version:
        raise RegistryVerificationError("npm version metadata identity or version drifted")
    return document


def _validated_tarball_url(*, package: str, version: str, tarball_url: Any) -> str:
    if not isinstance(tarball_url, str):
        raise RegistryVerificationError("npm version metadata omitted the tarball URL")
    try:
        parsed = urlsplit(tarball_url)
        explicit_port = parsed.port
    except ValueError as exc:
        raise RegistryVerificationError("npm version metadata returned an unexpected tarball URL") from exc
    expected_path = f"/{package}/-/{package.rsplit('/', maxsplit=1)[-1]}-{version}.tgz"
    if (
        parsed.scheme != "https"
        or parsed.hostname != "registry.npmjs.org"
        or explicit_port is not None
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path != expected_path
    ):
        raise RegistryVerificationError("npm version metadata returned an unexpected tarball URL")
    return tarball_url


def _load_local_artifact(path: Path, *, package: str, version: str) -> bytes:
    expected_name = f"{package.removeprefix('@').replace('/', '-')}-{version}.tgz"
    if path.name != expected_name or path.is_symlink() or not path.is_file():
        raise RegistryVerificationError("local npm artifact path or filename is not exact")
    size = path.stat().st_size
    if size <= 0 or size > _MAX_ARTIFACT_BYTES:
        raise RegistryVerificationError("local npm artifact size is outside the permitted range")
    body = path.read_bytes()
    if len(body) != size or len(body) > _MAX_ARTIFACT_BYTES:
        raise RegistryVerificationError("local npm artifact changed while it was being read")
    return body


def resolve_registry_artifact(
    *,
    package: str,
    version: str,
    artifact: Path,
    opener: Callable[..., Any] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    attempts: int = _DEFAULT_ATTEMPTS,
    delay_seconds: float = _DEFAULT_DELAY_SECONDS,
    retry_absence: bool = False,
) -> Literal["exact", "absent"]:
    """Return exact or absent after bounded transport and readback recovery."""
    if not _SCOPED_PACKAGE.fullmatch(package):
        raise ValueError("package must be an exact lowercase scoped npm package")
    if not _EXACT_VERSION.fullmatch(version):
        raise ValueError("version must be exact semantic versioning")
    if attempts < 1 or delay_seconds < 0:
        raise ValueError("retry configuration is invalid")

    local_bytes = _load_local_artifact(artifact, package=package, version=version)
    local_integrity = "sha512-" + base64.b64encode(hashlib.sha512(local_bytes).digest()).decode("ascii")
    active_opener = opener or build_opener(_RejectRedirectHandler()).open
    metadata_url = f"{_REGISTRY_ORIGIN}/{quote(package, safe='')}/{quote(version, safe='')}"

    for attempt in range(1, attempts + 1):
        try:
            metadata_body = _request_bytes(
                metadata_url,
                accept="application/vnd.npm.install-v1+json",
                label="npm version metadata readback",
                limit=_MAX_METADATA_BYTES,
                opener=active_opener,
            )
        except _RegistryRetryableError as exc:
            if attempt == attempts:
                raise RegistryVerificationError(f"{exc} after bounded retries") from exc
            sleep(delay_seconds)
            continue
        if metadata_body is None:
            if retry_absence and attempt < attempts:
                sleep(delay_seconds)
                continue
            return "absent"

        metadata = _metadata_document(metadata_body, package=package, version=version)
        dist = metadata.get("dist")
        if not isinstance(dist, dict):
            raise RegistryVerificationError("npm version metadata omitted the dist object")
        if dist.get("integrity") != local_integrity:
            raise RegistryVerificationError("npm version integrity does not match the local artifact")
        tarball_url = _validated_tarball_url(
            package=package,
            version=version,
            tarball_url=dist.get("tarball"),
        )
        try:
            registry_bytes = _request_bytes(
                tarball_url,
                accept="application/octet-stream",
                label="npm tarball readback",
                limit=len(local_bytes),
                opener=active_opener,
                expected_size=len(local_bytes),
            )
        except _RegistryRetryableError as exc:
            if attempt == attempts:
                raise RegistryVerificationError(f"{exc} after bounded retries") from exc
            sleep(delay_seconds)
            continue
        if registry_bytes is None:
            if retry_absence and attempt < attempts:
                sleep(delay_seconds)
                continue
            raise RegistryVerificationError("npm tarball was absent while exact version metadata exists")
        if len(registry_bytes) != len(local_bytes):
            raise RegistryVerificationError("npm tarball size does not match the local artifact")
        if not hmac.compare_digest(registry_bytes, local_bytes):
            raise RegistryVerificationError("npm tarball bytes do not match the local artifact")
        return "exact"

    raise RegistryVerificationError("npm registry artifact resolution exhausted its retry budget")


def verify_registry_artifact(
    *,
    package: str,
    version: str,
    artifact: Path,
    opener: Callable[..., Any] | None = None,
    sleep: Callable[[float], None] = time.sleep,
    attempts: int = _DEFAULT_ATTEMPTS,
    delay_seconds: float = _DEFAULT_DELAY_SECONDS,
) -> None:
    """Require exact registry metadata, integrity, URL, size, and artifact bytes."""
    state = resolve_registry_artifact(
        package=package,
        version=version,
        artifact=artifact,
        opener=opener,
        sleep=sleep,
        attempts=attempts,
        delay_seconds=delay_seconds,
        retry_absence=True,
    )
    if state != "exact":
        raise RegistryVerificationError("npm version metadata is authoritatively absent")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "mode",
        choices=("resolve", "verify"),
        default="verify",
        nargs="?",
    )
    parser.add_argument("--package", required=True)
    parser.add_argument("--version", required=True)
    parser.add_argument("--artifact", required=True, type=Path)
    args = parser.parse_args()

    try:
        state = resolve_registry_artifact(
            package=args.package,
            version=args.version,
            artifact=args.artifact,
            retry_absence=args.mode == "verify",
        )
    except (OSError, RegistryVerificationError, ValueError) as exc:
        print(f"::error::{exc}")
        return 1

    if args.mode == "resolve":
        print(state)
        return 0
    if state != "exact":
        print("::error::npm version metadata is authoritatively absent")
        return 1
    print(f"Verified exact npm registry bytes for {args.package}@{args.version}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
