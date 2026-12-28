"""Offline verifier tests. GitHub and Cosign are both stand-ins."""

import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("grant", Path(__file__).with_name("verify_grant.py"))
grant = importlib.util.module_from_spec(spec)
spec.loader.exec_module(grant)
IDENTITY = "https://github.com/example/source/.github/workflows/check.yml@refs/heads/main"
SHA = "a" * 40


def b64(value):
    return base64.b64encode(value).decode()


class GrantTests(unittest.TestCase):
    def setUp(self):
        self.now = 1000
        self.clock = 0
        self.calls = []
        self.claims = dict(grant.FIXED, target_sha=SHA, run_id=654, attempt=2, stage="npm",
                           issued_at=960, expires_at=1260)
        self.message = json.dumps(self.claims).encode()
        self.row = dict(id=41, app={"id": 79}, name="MCP authorization / npm", head_sha=SHA,
                        external_id="654:2:npm", status="completed", conclusion="success",
                        output={"summary": b64(self.message), "text": b64(b"test signature")})
        self.pages = [dict(total_count=1, check_runs=[self.row])]
        self.tag = {"ref": grant.REF, "object": {"type": "commit", "sha": SHA}}
        self.pause = False
        env = dict(GH_TOKEN="fixture", MCP_SOURCE_WORKFLOW_IDENTITY=IDENTITY, MCP_GRANT_APP_ID="79",
                   GITHUB_REPOSITORY=grant.REPO, GITHUB_REPOSITORY_ID="1287722140", GITHUB_REF=grant.REF,
                   GITHUB_EVENT_NAME="push", GITHUB_WORKFLOW_REF=grant.WORKFLOW, GITHUB_WORKFLOW_SHA=SHA,
                   GITHUB_SHA=SHA, GITHUB_RUN_ID="654", GITHUB_RUN_ATTEMPT="2")
        for mock in (patch.dict(os.environ, env, clear=True),
                     patch.object(grant, "SIGNER_SHA256", hashlib.sha256(IDENTITY.encode()).hexdigest()),
                     patch.object(subprocess, "run", self.command),
                     patch.object(grant.time, "time", lambda: self.now),
                     patch.object(grant.time, "monotonic", lambda: self.clock),
                     patch.object(grant.time, "sleep", self.sleep)):
            mock.start()
            self.addCleanup(mock.stop)

    def sleep(self, seconds):
        self.assertEqual(seconds, 25)
        self.clock += seconds

    def command(self, cmd, **opts):
        self.assertTrue(opts["check"])
        self.assertLessEqual(opts["timeout"], 60)
        if cmd[0] == "cosign":
            self.calls.append("verify")
            self.assertNotIn("GH_TOKEN", opts["env"])
            self.assertEqual(cmd[1], "verify-blob")
            self.assertEqual(cmd[cmd.index("--certificate-identity") + 1], IDENTITY)
            self.assertEqual(cmd[cmd.index("--certificate-oidc-issuer") + 1], "https://token.actions.githubusercontent.com")
            self.assertEqual(Path(cmd[-1]).read_bytes(), self.message)
            if Path(cmd[cmd.index("--bundle") + 1]).read_bytes() != b"test signature":
                raise subprocess.CalledProcessError(1, cmd)
            if self.pause:
                self.now = 1260
            return subprocess.CompletedProcess(cmd, 0)
        self.assertEqual(cmd[:6], ["gh", "api", "--hostname", "github.com", "--method", "GET"])
        if cmd[-1] == f"repos/{grant.REPO}/git/ref/tags/{grant.TAG}":
            self.calls.append("tag")
            data = self.tag
        else:
            self.calls.append("query")
            self.assertIn("--paginate", cmd)
            self.assertIn("--slurp", cmd)
            self.assertIn(f"repos/{grant.REPO}/commits/{SHA}/check-runs?filter=all", cmd[-1])
            data = self.pages
        return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(data).encode())

    def test_valid_grant_after_other_attempt(self):
        self.pages = [dict(total_count=2, check_runs=[dict(self.row, id=1, external_id="654:1:npm")]),
                      dict(total_count=2, check_runs=[self.row])]
        grant.authorize("npm")
        self.assertEqual(self.calls, ["query", "verify", "tag"])

    def test_wrong_context(self):
        for key in list(os.environ):
            with self.subTest(key=key), patch.dict(os.environ, {key: ""}), self.assertRaises(ValueError):
                grant.authorize("npm")
        self.assertEqual(self.calls, [])

    def test_untrusted_check(self):
        for change in (dict(app={"id": 80}), dict(name="other"), dict(head_sha="b"*40),
                       dict(status="in_progress"), dict(conclusion="skipped")):
            with self.subTest(change=change), patch.dict(self.row, change), self.assertRaises(ValueError):
                grant.authorize("npm")

    def test_missing_duplicate_or_incomplete(self):
        for rows in ([dict(self.row, id=42), self.row], [self.row], [self.row, self.row]):
            self.pages = [dict(total_count=2, check_runs=rows)]
            with self.assertRaises(ValueError):
                grant.authorize("npm")
        self.pages = [dict(total_count=0, check_runs=[])]
        with self.assertRaisesRegex(ValueError, "deadline"):
            grant.authorize("npm")
        self.assertEqual(self.clock, 3000)

    def test_replay_and_type_drift(self):
        for key, value in self.claims.items():
            wrong = value + 1 if isinstance(value, int) else "wrong"
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.row["output"]["summary"] = b64(json.dumps({**self.claims, key: wrong}).encode())
                grant.authorize("npm")
        for change in (dict(schema=True), dict(attempt=2.0), dict(issued_at=1001, expires_at=1301),
                       dict(issued_at=700, expires_at=1000), dict(extra=0)):
            self.row["output"]["summary"] = b64(json.dumps({**self.claims, **change}).encode())
            with self.assertRaises(ValueError):
                grant.authorize("npm")
        self.row["output"]["summary"] = b64(b'{"run_id":654,' + self.message[1:])
        with self.assertRaisesRegex(ValueError, "duplicate JSON"):
            grant.authorize("npm")
        self.assertNotIn("verify", self.calls)

    def test_bad_bundle(self):
        self.row["output"]["text"] = b64(b"invalid")
        with self.assertRaises(subprocess.CalledProcessError):
            grant.authorize("npm")
        self.assertNotIn("tag", self.calls)

    def test_rechecks_live_tag_and_freshness(self):
        with patch.dict(self.tag["object"], {"sha": "c"*40}), self.assertRaisesRegex(ValueError, "tag moved"):
            grant.authorize("npm")
        self.pause = True
        with self.assertRaisesRegex(ValueError, "expired"):
            grant.authorize("npm")


if __name__ == "__main__":
    unittest.main(verbosity=2)
