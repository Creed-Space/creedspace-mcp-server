#!/usr/bin/env python3
"""Create and verify the exact, signed MCP public release asset manifest."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any

_PACKAGE = "@creedspace/mcp-server"
_OIDC_ISSUER = "https://token.actions.githubusercontent.com"
_VERSION = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+$")
_GIT_SHA = re.compile(r"^[0-9a-f]{40}$")
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_REPOSITORY = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_POSITIVE_INTEGER = re.compile(r"^[1-9][0-9]*$")
_MAX_ASSET_BYTES = 64 * 1024 * 1024
_MANIFEST_NAME = "release-assets.json"
_MANIFEST_BUNDLE_NAME = "release-assets.sigstore.json"
_PACKAGE_BUNDLE_NAME = "creedspace-mcp-server.sigstore.json"
_SBOM_NAME = "sbom.spdx.json"
_SBOM_BUNDLE_NAME = "sbom.sigstore.json"


class MCPReleaseAssetError(RuntimeError):
    """The MCP release asset set or its signed manifest is not exact."""


def _regular_files(directory: Path) -> dict[str, Path]:
    if directory.is_symlink() or not directory.is_dir():
        raise MCPReleaseAssetError(f"release asset directory is not exact: {directory}")

    files: dict[str, Path] = {}
    for path in directory.iterdir():
        if path.is_symlink() or not path.is_file():
            raise MCPReleaseAssetError(f"release asset is not a regular file: {path}")
        files[path.name] = path
    return files


def _require_exact_names(
    files: dict[str, Path],
    expected: set[str],
    *,
    label: str,
) -> None:
    actual = set(files)
    if actual != expected:
        missing = sorted(expected - actual)
        extra = sorted(actual - expected)
        raise MCPReleaseAssetError(f"{label} asset set drifted; missing={missing}, extra={extra}")


def _sha256(path: Path) -> str:
    size = path.stat().st_size
    if size <= 0 or size > _MAX_ASSET_BYTES:
        raise MCPReleaseAssetError(f"release asset size is outside the permitted range: {path}")

    digest = hashlib.sha256()
    read_size = 0
    with path.open("rb") as asset:
        for chunk in iter(lambda: asset.read(1024 * 1024), b""):
            digest.update(chunk)
            read_size += len(chunk)
            if read_size > _MAX_ASSET_BYTES:
                raise MCPReleaseAssetError(f"release asset exceeded the permitted size while reading: {path}")
    if read_size != size:
        raise MCPReleaseAssetError(f"release asset changed while it was being read: {path}")
    return digest.hexdigest()


def _validate_inputs(
    *,
    version: str,
    source_sha: str,
    tag: str,
    package_sha256: str,
    repository: str,
    workflow_name: str,
    workflow_identity: str,
    run_id: str,
) -> None:
    if not _VERSION.fullmatch(version):
        raise ValueError("version must be exact semantic versioning")
    if tag != f"mcp-v{version}":
        raise ValueError("tag does not exactly match the MCP package version")
    if not _GIT_SHA.fullmatch(source_sha):
        raise ValueError("source SHA must be a lowercase 40-character Git SHA")
    if not _SHA256.fullmatch(package_sha256):
        raise ValueError("package SHA-256 must be a lowercase 64-character digest")
    if not _REPOSITORY.fullmatch(repository):
        raise ValueError("repository must be an owner/name pair")
    if workflow_name != "MCP Server Release":
        raise ValueError("workflow name is not the protected MCP release workflow")
    expected_identity = f"https://github.com/{repository}/.github/workflows/mcp-server-release.yml@refs/tags/{tag}"
    if workflow_identity != expected_identity:
        raise ValueError("Sigstore certificate identity does not match the exact workflow and tag")
    if not _POSITIVE_INTEGER.fullmatch(run_id):
        raise ValueError("workflow run ID must be a positive integer")


def _validate_run_attempt(run_attempt: Any) -> str:
    if not isinstance(run_attempt, str) or not _POSITIVE_INTEGER.fullmatch(run_attempt):
        raise ValueError("workflow producer run attempt must be a positive integer")
    return run_attempt


def _expected_asset_names(version: str) -> tuple[set[str], set[str], str]:
    package_name = f"creedspace-mcp-server-{version}.tgz"
    release_names = {package_name, "SHA256SUMS.txt", "release-manifest.json"}
    signature_inputs = {_PACKAGE_BUNDLE_NAME, _SBOM_NAME, _SBOM_BUNDLE_NAME}
    return release_names, signature_inputs, package_name


def _expected_manifest(
    *,
    release_files: dict[str, Path],
    signature_files: dict[str, Path],
    version: str,
    source_sha: str,
    tag: str,
    package_sha256: str,
    repository: str,
    workflow_name: str,
    workflow_identity: str,
    run_id: str,
    run_attempt: str,
) -> dict[str, Any]:
    assets = {
        name: _sha256(path)
        for name, path in sorted(
            {**release_files, **signature_files}.items(),
            key=lambda item: item[0],
        )
    }
    return {
        "assets": assets,
        "certificate_identity": workflow_identity,
        "certificate_oidc_issuer": _OIDC_ISSUER,
        "package": _PACKAGE,
        "package_sha256": package_sha256,
        "repository": repository,
        "run_attempt": run_attempt,
        "run_id": run_id,
        "schema_version": 1,
        "source_sha": source_sha,
        "tag": tag,
        "version": version,
        "workflow": workflow_name,
    }


def create_asset_manifest(
    *,
    release_dir: Path,
    signatures_dir: Path,
    version: str,
    source_sha: str,
    tag: str,
    package_sha256: str,
    repository: str,
    workflow_name: str,
    workflow_identity: str,
    run_id: str,
    run_attempt: str,
) -> Path:
    """Create the manifest only when the pre-manifest asset set is exact."""
    _validate_inputs(
        version=version,
        source_sha=source_sha,
        tag=tag,
        package_sha256=package_sha256,
        repository=repository,
        workflow_name=workflow_name,
        workflow_identity=workflow_identity,
        run_id=run_id,
    )
    _validate_run_attempt(run_attempt)
    release_names, signature_inputs, package_name = _expected_asset_names(version)
    release_files = _regular_files(release_dir)
    signature_files = _regular_files(signatures_dir)
    _require_exact_names(release_files, release_names, label="MCP release")
    _require_exact_names(signature_files, signature_inputs, label="MCP signature")
    if _sha256(release_files[package_name]) != package_sha256:
        raise MCPReleaseAssetError("MCP package digest does not match the release job output")

    manifest = _expected_manifest(
        release_files=release_files,
        signature_files=signature_files,
        version=version,
        source_sha=source_sha,
        tag=tag,
        package_sha256=package_sha256,
        repository=repository,
        workflow_name=workflow_name,
        workflow_identity=workflow_identity,
        run_id=run_id,
        run_attempt=run_attempt,
    )
    destination = signatures_dir / _MANIFEST_NAME
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    descriptor = os.open(destination, flags, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as output:
        json.dump(manifest, output, indent=2, sort_keys=True)
        output.write("\n")
    return destination


def verify_asset_manifest(
    *,
    release_dir: Path,
    signatures_dir: Path,
    version: str,
    source_sha: str,
    tag: str,
    package_sha256: str,
    repository: str,
    workflow_name: str,
    workflow_identity: str,
    run_id: str,
) -> None:
    """Verify exact assets while accepting a signed prior producer attempt."""
    _validate_inputs(
        version=version,
        source_sha=source_sha,
        tag=tag,
        package_sha256=package_sha256,
        repository=repository,
        workflow_name=workflow_name,
        workflow_identity=workflow_identity,
        run_id=run_id,
    )
    release_names, signature_inputs, package_name = _expected_asset_names(version)
    release_files = _regular_files(release_dir)
    all_signature_names = signature_inputs | {_MANIFEST_NAME, _MANIFEST_BUNDLE_NAME}
    signature_files = _regular_files(signatures_dir)
    _require_exact_names(release_files, release_names, label="MCP release")
    _require_exact_names(signature_files, all_signature_names, label="MCP signature")
    if _sha256(release_files[package_name]) != package_sha256:
        raise MCPReleaseAssetError("MCP package digest does not match the release job output")

    try:
        manifest = json.loads(signature_files[_MANIFEST_NAME].read_bytes())
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise MCPReleaseAssetError("MCP release asset manifest is not valid JSON") from exc
    if not isinstance(manifest, dict):
        raise MCPReleaseAssetError("MCP release asset manifest is not a JSON object")
    try:
        producer_run_attempt = _validate_run_attempt(manifest.get("run_attempt"))
    except ValueError as exc:
        raise MCPReleaseAssetError("MCP release asset manifest has an invalid producer run attempt") from exc

    bound_signature_files = {
        name: path for name, path in signature_files.items() if name not in {_MANIFEST_NAME, _MANIFEST_BUNDLE_NAME}
    }
    expected = _expected_manifest(
        release_files=release_files,
        signature_files=bound_signature_files,
        version=version,
        source_sha=source_sha,
        tag=tag,
        package_sha256=package_sha256,
        repository=repository,
        workflow_name=workflow_name,
        workflow_identity=workflow_identity,
        run_id=run_id,
        run_attempt=producer_run_attempt,
    )
    if manifest != expected:
        raise MCPReleaseAssetError("MCP release asset manifest metadata or bound asset digests drifted")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("create", "verify"))
    parser.add_argument("--release-dir", type=Path, default=Path("release"))
    parser.add_argument("--signatures-dir", type=Path, default=Path("signatures"))
    parser.add_argument("--version", required=True)
    parser.add_argument("--source-sha", required=True)
    parser.add_argument("--tag", required=True)
    parser.add_argument("--package-sha256", required=True)
    parser.add_argument("--repository", required=True)
    parser.add_argument("--workflow-name", required=True)
    parser.add_argument("--workflow-identity", required=True)
    parser.add_argument("--run-id", required=True)
    parser.add_argument("--run-attempt")
    args = parser.parse_args()
    kwargs = {
        "release_dir": args.release_dir,
        "signatures_dir": args.signatures_dir,
        "version": args.version,
        "source_sha": args.source_sha,
        "tag": args.tag,
        "package_sha256": args.package_sha256,
        "repository": args.repository,
        "workflow_name": args.workflow_name,
        "workflow_identity": args.workflow_identity,
        "run_id": args.run_id,
    }

    try:
        if args.mode == "create":
            if args.run_attempt is None:
                raise ValueError("--run-attempt is required when creating the manifest")
            create_asset_manifest(**kwargs, run_attempt=args.run_attempt)
        else:
            if args.run_attempt is not None:
                raise ValueError(
                    "--run-attempt is not accepted when verifying; "
                    "the signed producer attempt is validated from the manifest"
                )
            verify_asset_manifest(**kwargs)
    except (MCPReleaseAssetError, OSError, ValueError) as exc:
        print(f"::error::{exc}")
        return 1

    print(f"MCP release asset manifest {args.mode} passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
