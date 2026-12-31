"""Reconstruct one reviewed distribution. Any change requires new independent review."""
import argparse
import asyncio
import base64
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tarfile
import tempfile

NAME = "@creedspace/mcp-server"
VERSION = "2.0.1"
TGZ = "creedspace-mcp-server-2.0.1.tgz"
PUBLIC = "Creed-Space/creedspace-mcp-server"
INPUT = "16d55b7d50f133d099f25672285845ed19740e3a8f6b2f0c74898bd11e811bb0"
RAW = "4f59d0def0cd6adf5596a05d8f61c0021a6c97ad4bc65ba573ea501b88d83384"
DOC = "node_modules/which/CHANGELOG.md"
DOC_SHA = "89bc599ca0b3a119d711c62855b2e3619b734bf371ef55dcc049454313f9904e"
INVENTORY = "7648b360feafe36f4b5f5a82863b62cb9c85c9acb4eed6a31bba262d991bfc78"
FINAL = "7134b4b629d879aa2c899fa8acedfaa06214d5d97b20f6375b912193d4f202c8"
PINS = {"@modelcontextprotocol/sdk": "1.32.1", "commander": "12.1.0",
        "cors": "2.8.5", "express": "4.22.3", "express-rate-limit": "7.5.1", "zod": "4.6.7"}
SERVER = {"name": "creedspace", "version": VERSION, "title": "Creed Space",
          "websiteUrl": "https://www.creed.space/",
          "icons": [{"src": "https://www.creed.space/brand/appicon-192.png",
                     "mimeType": "image/png", "sizes": ["192x192"]}]}
TOOLS = """adjudicate attest_response clear_cache get_active_persona get_anchor get_constitution
get_constitution_by_id get_system_prompt get_uvc_qualities heartbeat list_personas
perform_multi_scale_handshake search_constitutions set_persona""".split()


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def validate_lock(pkg, lock):
    packages = lock["packages"]
    root = packages[""]
    for record in (pkg, lock, root):
        check(record["name"] == NAME and record["version"] == VERSION, "package identity")
    check(pkg["repository"] == {"type": "git", "url": f"git+https://github.com/{PUBLIC}.git"}
          and pkg["mcpName"] == "io.github." + PUBLIC, "repository identity")
    for record in (pkg, root):
        check(record["dependencies"] == PINS and record["bundleDependencies"] == list(PINS)
              and record["bin"] == {"creedspace-mcp": "dist/cli.js"}
              and "scripts" not in record and "devDependencies" not in record, "runtime manifest")
    check(lock["lockfileVersion"] == 3 and len(packages) == 138, "runtime inventory")
    for name, pin in PINS.items():
        check(packages["node_modules/" + name]["version"] == pin, "direct pin")
    for path, item in packages.items():
        if not path:
            continue
        check(path.startswith("node_modules/") and item["inBundle"] is True
              and not item.get("link") and not item.get("dev")
              and re.fullmatch(r"\d+\.\d+\.\d+", item["version"])
              and item["resolved"].startswith("https://registry.npmjs.org/")
              and item["integrity"].startswith("sha512-")
              and len(base64.b64decode(item["integrity"][7:], validate=True)) == 64,
              "invalid runtime dependency")
    return packages


def inputs(source):
    check(not source.is_symlink() and source.is_dir(), "distribution directory")
    files = {}
    for path in source.rglob("*"):
        name = path.relative_to(source).as_posix()
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode):
            check(name in ("dist", "dist/transports", "dist/types"), "unexpected directory")
            continue
        check(stat.S_ISREG(mode) and stat.S_IMODE(mode) == 0o644, "file type or mode")
        files[name] = path.read_bytes()
    # This one digest binds every relative path, byte count, file mode and SHA-256.
    rows = {name: dict(sha256=sha(data), size=len(data), mode="0o644")
            for name, data in files.items()}
    digest = sha(json.dumps(rows, sort_keys=True, separators=(",", ":")).encode())
    check(len(rows) == 34 and digest == INPUT, "unreviewed distribution")
    return files


def archive(data, raw):
    check(sha(data) == (RAW if raw else FINAL), "archive digest " + sha(data))
    inventory = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as stream:
        for entry in stream:
            path = PurePosixPath(entry.name)
            check(entry.isfile() and entry.mode in (0o644, 0o755)
                  and entry.name.startswith("package/") and str(path) == entry.name
                  and ".." not in path.parts and "\\" not in entry.name, "archive path")
            key = entry.name[len("package/"):]
            check(key not in inventory, "duplicate member")
            inventory[key] = (entry.mode, sha(stream.extractfile(entry).read()))
    if raw:
        check(inventory.pop(DOC, None) == (0o644, DOC_SHA), "upstream documentation")
    encoded = (json.dumps(dict(sorted(inventory.items())), indent=2) + "\n").encode()
    check(len(inventory) == 4501 and sha(encoded) == INVENTORY, "archive inventory")
    return inventory


async def smoke(app, cli):
    # No inherited environment. Refuse socket connections even if offline mode regresses.
    guard = "data:text/javascript,import net from 'node:net';net.Socket.prototype.connect=()=>process.exit(91)"
    child = await asyncio.create_subprocess_exec(
        "node", "--import", guard, str(cli), "--offline", "--no-cache",
        env={"HOME": str(app), "NO_COLOR": "1", "PATH": os.environ["PATH"]}, cwd=app,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE)

    async def request(method, params, number=None):
        message = dict(jsonrpc="2.0", method=method, params=params)
        if number is not None:
            message["id"] = number
        child.stdin.write(json.dumps(message).encode() + b"\n")
        await child.stdin.drain()
        if number is not None:
            response = json.loads(await child.stdout.readline())
            check(response["jsonrpc"] == "2.0" and response["id"] == number, "MCP response")
            return response["result"]

    try:
        result = await request("initialize", dict(protocolVersion="2025-06-18", capabilities={},
                               clientInfo=dict(name="distribution-test", version="1.0.0")), 1)
        check(result["serverInfo"] == SERVER, "server branding")
        await request("notifications/initialized", {})
        listing = await request("tools/list", {}, 2)
        check(sorted(t["name"] for t in listing["tools"]) == TOOLS
              and not listing.get("nextCursor"), "tool inventory")
    finally:
        child.stdin.close()
        check(await asyncio.wait_for(child.wait(), 8) == 0, "stdio exit")


def build(work):
    files = inputs(Path("distribution"))
    packages = validate_lock(json.loads(files["package.json"]), json.loads(files["npm-shrinkwrap.json"]))
    pkg = work / "input"
    for name, data in files.items():
        path = pkg / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(0o644)

    env = dict(PATH=os.environ["PATH"], HOME=str(work), npm_config_userconfig=os.devnull,
               npm_config_globalconfig=str(work / "empty.npmrc"), npm_config_ignore_scripts="true",
               npm_config_audit="false", npm_config_fund="false", npm_config_update_notifier="false")
    for key in ("npm_config_offline", "npm_config_cache"):
        env[key] = os.getenv(key, os.getenv(key.upper(), "false" if key.endswith("offline") else str(work / "cache")))

    def run(at, *args):
        return subprocess.check_output(args, env=env, cwd=at, timeout=240).decode().strip()

    check(run(pkg, "node", "--version") == "v24.18.0"
          and run(pkg, "npm", "--version") == "11.16.0", "toolchain")
    run(pkg, "npm", "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund")
    for name, row in packages.items():
        check(json.loads((pkg / name / "package.json").read_bytes())["version"] == row["version"],
              "installed dependency version")

    def pack(folder, raw):
        out = work / ("raw" if raw else "final")
        out.mkdir()
        receipt, = json.loads(run(folder, "npm", "pack", "--offline", "--ignore-scripts",
                                  "--json", "--pack-destination", str(out)))
        check(receipt["name"] == NAME and receipt["version"] == VERSION
              and receipt["filename"] == TGZ and receipt["entryCount"] == (4502 if raw else 4501),
              "package receipt")
        data = (out / TGZ).read_bytes()
        return data, archive(data, raw)

    _, inventory = pack(pkg, True)
    stage = work / "stage"
    for key, (_, digest) in inventory.items():
        source = pkg / key
        check(not source.is_symlink() and sha(source.read_bytes()) == digest, "staging drift")
        target = stage / key
        target.parent.mkdir(parents=True, exist_ok=True)
        os.link(source, target)
    data, final = pack(stage, False)
    check(final == inventory, "repack drift")
    app = work / "consumer"
    app.mkdir()
    (app / "package.json").write_text('{"name":"consumer","version":"0.0.0","private":true}')
    run(app, "npm", "install", "--offline", "--ignore-scripts", "--no-save",
        "--no-package-lock", str(work / "final" / TGZ))
    installed = app / "node_modules" / NAME
    for key, (_, digest) in final.items():
        path = installed / key
        check(not path.is_symlink() and sha(path.read_bytes()) == digest, "installed content")
    cli = installed / "dist/cli.js"
    check((app / "node_modules/.bin/creedspace-mcp").resolve() == cli, "installed executable")
    asyncio.run(asyncio.wait_for(smoke(app, cli), 30))
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, choices=["release"])
    output = Path(parser.parse_args().output)
    check(not output.is_symlink() and not output.exists(), "output must be new")
    with tempfile.TemporaryDirectory() as tmp:
        artifact = build(Path(tmp).resolve())
    output.mkdir()
    with (output / TGZ).open("xb") as stream:
        stream.write(artifact)
    print(FINAL, TGZ)
