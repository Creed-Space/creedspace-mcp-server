"""Offline rejection tests. No npm invocation, cache, credentials or network required."""
import base64
import importlib.util
import io
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("builder", Path(__file__).with_name("build_distribution.py"))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class InputTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.file = self.root / "file.js"
        self.file.write_bytes(b"sample")
        self.file.chmod(0o644)

    def test_extra_directory(self):
        for name in [".hidden", "node_modules"]:
            with self.subTest(name=name):
                (self.root / name).mkdir()
                with self.assertRaisesRegex(ValueError, "unexpected directory"):
                    builder.inputs(self.root)
                (self.root / name).rmdir()

    def test_file_and_directory_symlinks(self):
        for target in [self.file, self.root]:
            with self.subTest(target=target):
                link = self.root / "link"
                link.symlink_to(target)
                with self.assertRaisesRegex(ValueError, "file type"):
                    builder.inputs(self.root)
                link.unlink()

    def test_executable(self):
        self.file.chmod(0o755)
        with self.assertRaisesRegex(ValueError, "mode"):
            builder.inputs(self.root)

    def test_wrong_contents_at_exact_count(self):
        for index in range(33):
            path = self.root / f"sample-{index}"
            path.write_bytes(b"sample")
            path.chmod(0o644)
        with self.assertRaisesRegex(ValueError, "unreviewed"):
            builder.inputs(self.root)

    def test_extra_hidden_file(self):
        (self.root / ".npmrc").write_bytes(b"")
        with self.assertRaises(ValueError):
            builder.inputs(self.root)


class LockTests(unittest.TestCase):
    def setUp(self):
        root = dict(name=builder.NAME, version=builder.VERSION, dependencies=builder.PINS.copy(),
                    bundleDependencies=list(builder.PINS), bin={"creedspace-mcp": "dist/cli.js"})
        self.pkg = dict(root, mcpName="io.github." + builder.PUBLIC,
                        repository=dict(type="git", url=f"git+https://github.com/{builder.PUBLIC}.git"))
        pins = {**builder.PINS, **{f"fixture-{i}": "1.0.0" for i in range(131)}}
        rows = {"node_modules/" + name: dict(version=pin, inBundle=True,
                resolved="https://registry.npmjs.org/fixture/-/fixture.tgz",
                integrity="sha512-" + base64.b64encode(bytes(64)).decode())
                for name, pin in pins.items()}
        self.lock = dict(name=builder.NAME, version=builder.VERSION, lockfileVersion=3,
                         packages={"": root, **rows})
        builder.validate_lock(self.pkg, self.lock)

    def test_runtime_drift(self):
        row = self.lock["packages"]["node_modules/zod"]
        for name, value in [("version", "4.6.8"), ("resolved", "file:../unknown.tgz"),
                            ("inBundle", False), ("integrity", "sha512-AA=="),
                            ("link", True), ("dev", True)]:
            with self.subTest(field=name), patch.dict(row, {name: value}):
                with self.assertRaises(ValueError):
                    builder.validate_lock(self.pkg, self.lock)

    def test_manifest_drift(self):
        for name, value in [("scripts", {"install": "unexpected"}), ("version", "2.0.2"),
                            ("repository", {}), ("bundleDependencies", []),
                            ("dependencies", {**builder.PINS, "zod": "^4.6.7"})]:
            with self.subTest(field=name), patch.dict(self.pkg, {name: value}):
                with self.assertRaises(ValueError):
                    builder.validate_lock(self.pkg, self.lock)


class ArchiveTests(unittest.TestCase):
    def test_unknown_archives_rejected_before_parsing(self):
        for raw in (False, True):
            with self.subTest(raw=raw), self.assertRaisesRegex(ValueError, "archive digest"):
                builder.archive(b"unknown", raw)

    def test_member_validation_after_digest_gate(self):
        for name, error in [("../escape", "archive path"), (builder.DOC, "upstream documentation")]:
            stream = io.BytesIO()
            with tarfile.open(fileobj=stream, mode="w:gz") as archive:
                entry = tarfile.TarInfo("package/" + name)
                archive.addfile(entry)
            data = stream.getvalue()
            # Exercise the independent inner checks with a synthetic outer digest.
            with self.subTest(name=name), patch.object(builder, "RAW", builder.sha(data)):
                with self.assertRaisesRegex(ValueError, error):
                    builder.archive(data, True)


if __name__ == "__main__":
    unittest.main()
