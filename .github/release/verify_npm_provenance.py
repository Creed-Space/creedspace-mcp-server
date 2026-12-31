"""Check the signed npm provenance returned by the pinned npm client before release creation."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

REPO = "https://github.com/Creed-Space/creedspace-mcp-server"
TAG = "refs/tags/mcp-v2.0.1"
PACKAGE = "@creedspace/mcp-server"
NAME = "pkg:npm/%40creedspace/mcp-server@2.0.1"
FINAL = "7134b4b629d879aa2c899fa8acedfaa06214d5d97b20f6375b912193d4f202c8"
PREDICATE = "https://slsa.dev/provenance/v1"


def check(condition):
    if not condition:
        raise ValueError("npm provenance verification failed")


def validate(report, digest, sha, run, attempt):
    check(not report["invalid"] and not report["missing"])
    match, = [r for r in report["verified"] if r["name"] == PACKAGE and r["version"] == "2.0.1"]
    att, = [r for r in match["attestationBundles"] if r["predicateType"] == PREDICATE]
    # npm audit signatures already verified the DSSE envelope, registry signature and trust roots.
    statement = json.loads(base64.b64decode(att["bundle"]["dsseEnvelope"]["payload"], validate=True))
    check(statement["_type"] == "https://in-toto.io/Statement/v1" and statement["predicateType"] == PREDICATE)
    check(statement["subject"] == [{"name": NAME, "digest": {"sha512": digest}}])
    build = statement["predicate"]["buildDefinition"]
    check(build["buildType"] == "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1")
    check(build["externalParameters"]["workflow"] == dict(
        ref=TAG, repository=REPO, path=".github/workflows/mcp-server-release.yml"))
    github = build["internalParameters"]["github"]
    check(github["event_name"] == "push" and github["repository_id"] == "1287722140")
    check(build["resolvedDependencies"] == [{"uri": f"git+{REPO}@{TAG}", "digest": {"gitCommit": sha}}])
    details = statement["predicate"]["runDetails"]
    check(details["builder"]["id"] == "https://github.com/actions/runner/github-hosted")
    invocation = re.fullmatch(re.escape(f"{REPO}/actions/runs/{run}/attempts/") + "([1-9][0-9]*)",
                              details["metadata"]["invocationId"])
    check(invocation and int(invocation[1]) <= int(attempt))


def main():
    data = Path("release/creedspace-mcp-server-2.0.1.tgz").read_bytes()
    check(hashlib.sha256(data).hexdigest() == FINAL)
    with tempfile.TemporaryDirectory() as folder:
        env = {"PATH": os.environ["PATH"], "HOME": folder, "npm_config_registry": "https://registry.npmjs.org/",
               "npm_config_ignore_scripts": "true", "npm_config_userconfig": os.devnull}
        def npm(*args):
            return subprocess.check_output(["npm", *args], cwd=folder, env=env, timeout=240)
        check(npm("--version").strip() == b"11.16.0")
        Path(folder, "package.json").write_text('{"name":"verify-install","version":"0.0.0","private":true}')
        npm("install", "--ignore-scripts", "--no-fund", "--no-audit", "--save-exact", PACKAGE+"@2.0.1")
        lock = json.loads(Path(folder, "package-lock.json").read_bytes())
        digest = hashlib.sha512(data)
        check(lock["packages"]["node_modules/"+PACKAGE]["integrity"] ==
              "sha512-" + base64.b64encode(digest.digest()).decode())
        result = json.loads(npm("audit", "signatures", "--json", "--include-attestations"))
        validate(result, digest.hexdigest(), os.environ["GITHUB_SHA"],
                 os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"])


if __name__ == "__main__":
    main()
