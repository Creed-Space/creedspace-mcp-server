"""Release contract tests. No network, credentials, packages or signature services."""
import base64
import copy
import importlib.util
import json
from pathlib import Path
import re
import unittest
from unittest.mock import patch
import os
import subprocess

ROOT = Path(__file__).resolve().parents[2]
FLOW = (ROOT/".github/workflows/mcp-server-release.yml").read_text()


def load(path):
    spec = importlib.util.spec_from_file_location("module", ROOT/path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


p = load(".github/release/verify_npm_provenance.py")
grant = load(".github/release/verify_grant.py")
build = load(".github/release/build_distribution.py")
checks = load("scripts/ci/verify_required_release_checks.py")


class ReleasePolicy(unittest.TestCase):
    def test_no_alternate_publication(self):
        self.assertNotIn("workflow_dispatch", FLOW)
        self.assertNotIn("secrets.NPM_TOKEN", FLOW)
        self.assertFalse((ROOT/".github/workflows/publish.yml").exists())
        self.assertIn('      - "mcp-v2.0.1"', FLOW)
        self.assertEqual(FLOW.count("npm publish "), 1)
        self.assertIn("--ignore-scripts --access public --provenance", FLOW)
        self.assertIn("test \"$GITHUB_REF_PROTECTED\" = true", FLOW)
        self.assertEqual(FLOW.count("scripts/ci/verify_public_release_eligibility.sh"), 3)
        self.assertEqual(FLOW.count("name: mcp-github-release-production"), 2)
        self.assertEqual(FLOW.count("name: mcp-npm-production"), 1)
        self.assertIn("IMMUTABLE_RELEASES_READ_TOKEN", FLOW)
        self.assertEqual(FLOW.count("--asset-glob "), 8)
        self.assertIn("actions/attest-build-provenance@", FLOW)
        self.assertEqual(FLOW.count("gh attestation verify "), 2)
        self.assertEqual(FLOW.count("cosign verify-blob"), 9)
        self.assertEqual(FLOW.count("verify_mcp_release_assets.py verify"), 3)
        for action in re.findall(r"uses: (\S+)", FLOW):
            self.assertRegex(action, r"@[a-f0-9]{40}$")

    def test_final_publication_recheck(self):
        helper=load("scripts/ci/create_github_release.py")
        source=(ROOT/"scripts/ci/create_github_release.py").read_text()
        first=source.index('operation="draft verification"')
        self.assertLess(first,source.index("_revalidate_publication(repository, tag, target_commitish)"))
        self.assertLess(source.index("_revalidate_publication(repository, tag, target_commitish)"),source.index('method="PATCH"'))
        env={"GITHUB_SHA":"a"*40,"GITHUB_REF_PROTECTED":"true","GH_IMMUTABLE_RELEASES_TOKEN":"fixture"}
        with patch.dict(os.environ,env,clear=True),patch.object(helper.subprocess,"check_output",return_value="a"*40), \
             patch.object(helper.subprocess,"run") as call:
            helper._revalidate_publication(grant.REPO,grant.TAG,"a"*40)
            self.assertEqual(call.call_args.args[0][-3:],["--stage","release","--now"])
            self.assertNotIn("GH_IMMUTABLE_RELEASES_TOKEN",call.call_args.kwargs["env"])
            call.side_effect=[None,subprocess.CalledProcessError(1,"verify_grant")]
            with self.assertRaises(helper.ReleaseCreationError):
                helper._revalidate_publication(grant.REPO,grant.TAG,"a"*40)
            with self.assertRaises(helper.ReleaseCreationError):
                helper._revalidate_publication(grant.REPO,grant.TAG,"b"*40)

    def test_required_checks(self):
        self.assertEqual(set(checks.REQUIRED_CHECK_PROVENANCE),
                         {"test (20.x)", "test (22.x)", "Distribution integrity"})
        for stage in ("authority", "npm", "release"):
            self.assertIn("verify_grant.py --stage "+stage, FLOW)
        self.assertLess(FLOW.index("--stage npm --now"), FLOW.index("npm publish "))
        self.assertLess(FLOW.index("--stage release --now"), FLOW.index("create_github_release.py"))
        self.assertLess(FLOW.index("verify_npm_provenance.py"), FLOW.index("create_github_release.py"))
        self.assertLess(FLOW.index("Generate build provenance attestation"), FLOW.index("npm publish "))
        self.assertEqual(grant.FIXED["package_sha256"], p.FINAL)
        self.assertEqual(build.FINAL, p.FINAL)
        self.assertIn(p.FINAL, FLOW)

    def fixture(self):
        return {"_type":"https://in-toto.io/Statement/v1","predicateType":p.PREDICATE,
                "subject":[{"name":p.NAME,"digest":{"sha512":"b"*128}}],
                "predicate":{"buildDefinition":{
                    "buildType":"https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
                    "externalParameters":{"workflow":{"ref":p.TAG,"repository":p.REPO,
                                               "path":".github/workflows/mcp-server-release.yml"}},
                    "internalParameters":{"github":{"event_name":"push","repository_id":"1287722140"}},
                    "resolvedDependencies":[{"uri":"git+"+p.REPO+"@"+p.TAG,"digest":{"gitCommit":"a"*40}}]},
                    "runDetails":{"builder":{"id":"https://github.com/actions/runner/github-hosted"},
                                  "metadata":{"invocationId":p.REPO+"/actions/runs/75/attempts/1"}}}}

    def report(self, stmt):
        claim = {"predicateType":p.PREDICATE,"bundle":{"dsseEnvelope":{
            "payload":base64.b64encode(json.dumps(stmt).encode()).decode()}}}
        return {"invalid":[],"missing":[],"verified":[{"name":p.PACKAGE,"version":"2.0.1",
                                                     "attestationBundles":[claim]}]}

    def test_exact_or_previous_attempt(self):
        for attempt in ("1","2"):
            p.validate(self.report(self.fixture()),"b"*128,"a"*40,"75",attempt)

    def test_rejects_replays(self):
        for i,value in enumerate(["0"*128,"c"*40,"20","0"]):
            args=["b"*128,"a"*40,"75","1"]
            args[i]=value
            with self.subTest(i=i),self.assertRaises(ValueError):
                p.validate(self.report(self.fixture()),*args)
        for key in ("invalid","missing","verified"):
            report=self.report(self.fixture())
            report[key].append(copy.deepcopy(report["verified"][0]))
            with self.subTest(key=key),self.assertRaises(ValueError):
                p.validate(report,"b"*128,"a"*40,"75","1")

    def test_rejects_untrusted_workflow_and_builder(self):
        for part in ("ref","repository","path","builder"):
            stmt=self.fixture()
            if part=="builder":
                stmt["predicate"]["runDetails"]["builder"]["id"]="self-hosted"
            else:
                stmt["predicate"]["buildDefinition"]["externalParameters"]["workflow"][part]="other"
            with self.subTest(part=part),self.assertRaises(ValueError):
                p.validate(self.report(stmt),"b"*128,"a"*40,"75","1")


if __name__ == "__main__":
    unittest.main(verbosity=2)
