"""Require a fresh, operation-specific signature before a protected release step."""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
from urllib.parse import quote

REPO = "Creed-Space/creedspace-mcp-server"
TAG = "mcp-v2.0.0"
REF = f"refs/tags/{TAG}"
WORKFLOW = f"{REPO}/.github/workflows/mcp-server-release.yml@{REF}"
SIGNER_SHA256 = "d18d904a741f8788ae39efdf1b3a806e4080c6f27ce772471678dfc28180109b"
ISSUER = "https://token.actions.githubusercontent.com"
STAGES = ("authority", "npm", "release")
FIXED = {
    "schema": 1,
    "source_id": 1005162736,
    "source_sha": "f64d1a75c581ebd56bf8f109b56b09853faef944",
    "target_id": 1287722140,
    "tag": TAG,
    "package_sha256": "116c7a1f9366caf8699a603fbb2e0950d593d2231c8b58d1b64499e8c144d5b5",
}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "duplicate JSON field")
    return result


def context(stage):
    env = os.environ
    require(stage in STAGES and env.get("GH_TOKEN"), "missing release context")
    sha = env["GITHUB_SHA"]
    require(re.fullmatch("[0-9a-f]{40}", sha), "invalid release commit")
    for key, value in (
        ("GITHUB_REPOSITORY", REPO), ("GITHUB_REPOSITORY_ID", str(FIXED["target_id"])),
        ("GITHUB_EVENT_NAME", "push"), ("GITHUB_REF", REF),
        ("GITHUB_WORKFLOW_REF", WORKFLOW), ("GITHUB_WORKFLOW_SHA", sha),
    ):
        require(env.get(key) == value, "unexpected " + key)
    for key in ("MCP_GRANT_APP_ID", "GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT"):
        require(re.fullmatch("[1-9][0-9]*", env[key]), "invalid " + key)
    identity = env["MCP_SOURCE_WORKFLOW_IDENTITY"]
    require(hashlib.sha256(identity.encode()).hexdigest() == SIGNER_SHA256, "unexpected issuer workflow")
    claims = dict(FIXED, target_sha=sha, run_id=int(env["GITHUB_RUN_ID"]),
                  attempt=int(env["GITHUB_RUN_ATTEMPT"]), stage=stage)
    return claims, int(env["MCP_GRANT_APP_ID"]), identity


def timeout(deadline):
    remaining = deadline - time.monotonic()
    require(remaining > 0, "authorization deadline expired")
    return min(60, remaining)


def api(path, deadline, *, pages=False):
    flags = ["--paginate", "--slurp"] if pages else []
    response = subprocess.run(
        ["gh", "api", "--hostname", "github.com", "--method", "GET", *flags, f"repos/{REPO}/{path}"],
        check=True, capture_output=True, timeout=timeout(deadline),
    )
    return json.loads(response.stdout, object_pairs_hook=unique)


def lookup(claims, app_id, deadline):
    name = "MCP authorization / " + claims["stage"]
    external = "{run_id}:{attempt}:{stage}".format(**claims)
    pages = api(f"commits/{claims['target_sha']}/check-runs?filter=all&per_page=100&check_name={quote(name, safe='')}",
                deadline, pages=True)
    require(type(pages) is list and pages, "missing check pages")
    total = pages[0]["total_count"]
    require(type(total) is int and total >= 0, "invalid total")
    rows = []
    for page in pages:
        require(type(page["total_count"]) is int and page["total_count"] == total
                and type(page["check_runs"]) is list, "inconsistent page")
        rows.extend(page["check_runs"])
    require(len(rows) == total and len({row["id"] for row in rows}) == total, "incomplete check set")
    matching = [row for row in rows if row.get("external_id") == external]
    if not matching:
        return None
    require(len(matching) == 1, "duplicate authorization")
    row = matching[0]
    require(row["name"] == name and row["head_sha"] == claims["target_sha"]
            and type(row["app"]["id"]) is int and row["app"]["id"] == app_id
            and row["status"] == "completed" and row["conclusion"] == "success",
            "untrusted authorization check")
    return row["output"]


def verify(output, claims, identity, deadline):
    message = base64.b64decode(output["summary"], validate=True)
    bundle = base64.b64decode(output["text"], validate=True)
    require(0 < len(message) <= 4096 and 0 < len(bundle) <= 49152, "invalid proof size")
    doc = json.loads(message.decode("utf-8"), object_pairs_hook=unique)
    require(type(doc) is dict and set(doc) == set(claims) | {"issued_at", "expires_at"}, "grant shape")
    for key, value in claims.items():
        require(type(doc[key]) is type(value) and doc[key] == value, "grant mismatch on " + key)
    issued, expires = doc["issued_at"], doc["expires_at"]
    require(type(issued) is int and type(expires) is int and expires == issued + 300
            and issued <= time.time() < expires, "stale or invalid grant")
    with tempfile.TemporaryDirectory() as directory:
        blob = Path(directory) / "grant"
        proof = Path(directory) / "bundle.json"
        blob.write_bytes(message)
        proof.write_bytes(bundle)
        subprocess.run(
            ["cosign", "verify-blob", "--bundle", str(proof), "--certificate-identity", identity,
             "--certificate-oidc-issuer", ISSUER, str(blob)],
            check=True, capture_output=True, timeout=timeout(deadline),
            env={k: os.environ[k] for k in ("PATH", "HOME") if k in os.environ},
        )
    tag = api(f"git/ref/tags/{TAG}", deadline)
    require(tag["ref"] == REF and tag["object"]["type"] == "commit"
            and tag["object"]["sha"] == claims["target_sha"], "live tag moved")
    require(issued <= time.time() < expires and time.monotonic() < deadline, "authorization expired")


def authorize(stage, now=False):
    claims, app_id, identity = context(stage)
    deadline = time.monotonic() + (75 if now else 3000)
    while True:
        output = lookup(claims, app_id, deadline)
        if output is not None:
            verify(output, claims, identity, deadline)
            return
        require(not now, 'required authorization disappeared')
        time.sleep(min(25, timeout(deadline)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", required=True, choices=STAGES)
    try:
        parser.add_argument('--now', action='store_true')
        args = parser.parse_args()
        authorize(args.stage, args.now)
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
        # Provider output, signed payload and credentials must stay out of the log.
        raise SystemExit("Release authorization rejected (" + type(exc).__name__ + ")") from None
    print("Verified signed release authorization.")
