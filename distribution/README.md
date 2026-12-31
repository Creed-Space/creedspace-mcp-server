<a href="https://www.creed.space/"><img src="https://www.creed.space/brand/appicon-192.png" width="72" alt="Creed Space"></a>

# Creed Space MCP Server

Choose a persona, explore constitutions and review proposed actions against your values.

[![npm version](https://img.shields.io/npm/v/@creedspace/mcp-server.svg)](https://www.npmjs.com/package/@creedspace/mcp-server)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

## Available in

Install [`@creedspace/mcp-server` from npm](https://www.npmjs.com/package/@creedspace/mcp-server) or search for `io.github.Creed-Space/creedspace-mcp-server` in a registry-aware client.

[Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Creed-Space%2Fcreedspace-mcp-server/versions/latest) · [Public mirror](https://github.com/Creed-Space/creedspace-mcp-server) · [Quick start](#quick-start)

This distribution contains the compiled client, its type definitions and locked runtime dependencies.

## Migrating from 1.x to 2.0

- Remove `baseUrl` from configuration files. Use `apiUrl`, `--url` or `CREEDSPACE_API_URL` for all tools, including `adjudicate`. In code, omit `baseUrl` or match the resolved API URL exactly.
- Supply `CREEDSPACE_API_KEY` through the invoking process. Remove `--api-key` and file-based `apiKey`. The server no longer loads `.env`. For HTTP clients, configure a separate `CREEDSPACE_MCP_AUTH_TOKEN`.
- Update consumers of exported schemas to Zod 4. Remove references to `preview_export`, `get_scale_attestation`, `getExportPreview`, `getScaleAttestation`, `ExportConfig`, `GetScaleAttestationSchema` and `GetScaleAttestationArgs`. Use the signed-in web app for export previews.
- For `perform_multi_scale_handshake`, supply at least two parties and a key with the `safety_stack:multi_scale` scope. Use ambassador, nanny, sentinel, godparent, muse, mediator or the anchor alias for party personas. For `adjudicate`, use integer adherence levels and at most 20 constitutions.
- Set the persona in each stateful HTTP session. In stateless mode, pass `persona_id` with each call instead of calling `set_persona`. HTTP cache clearing requires inbound authentication.
- Expect full SHA-256 creed hashes and handle failed lookups. Treat an `unverified` attestation as incomplete. A missing check cannot establish a pass.

## Quick Start

These instructions target 2.0.1. Check `npm view @creedspace/mcp-server@2.0.1 version` first. If the registry does not return `2.0.1`, wait for publication before using the pinned commands. The directory listing can update separately.

```bash
# Install the exact reviewed release without lifecycle scripts
npm install --global --ignore-scripts --save-exact @creedspace/mcp-server@2.0.1

# STDIO transport (Claude Desktop, OpenAI Codex)
creedspace-mcp --persona ambassador

# HTTP transport (OpenAI Agents SDK)
creedspace-mcp --transport http --port 3100

# Test API connection
creedspace-mcp test
```

## What is Creed Space?

Creed Space provides AI safety guardrails as personas built from written constitutions. Each persona supplies rules an MCP-connected assistant can retrieve and check against, steering it toward defined ethical boundaries. Adherence depends on the client model and on whether your client acts on the decisions.

- 🛡️ **Lets the assistant check a draft response** against the active persona's "never" list (`attest_response`, a word search) whenever it calls the tool. Entries that a word search can't find are named, and the result is then `unverified`
- 🎯 **Supplies the active persona's rules** (constitution, anchor and a policy decision via `adjudicate`) for the assistant to apply
- 🚀 **Works with any MCP-compatible client** over stdio or HTTP

## Available Personas

| Persona    | Icon | Purpose                                        |
| ---------- | ---- | ---------------------------------------------- |
| Ambassador | 🤝   | Professional communication                     |
| Nanny      | 👶   | Child-safe interactions                        |
| Sentinel   | 🛡️   | Privacy and security focus                     |
| Godparent  | 🕊️   | Religious and ethical guidance                 |
| Muse       | 🎨   | Creative exploration                           |
| Mediator   | ⚖️   | Fair resolution and balanced decisions         |
| Educator   | 🎓   | Pedagogical scaffolding and knowledge transfer |

`anchor` is still accepted as a persona id and resolves to `ambassador`.

## Installation

### Option 1: Reviewed Global Installation (Recommended)

```bash
npm install --global --ignore-scripts --save-exact @creedspace/mcp-server@2.0.1
creedspace-mcp --persona ambassador
```

### Option 2: Global Installation

```bash
npm install --global --ignore-scripts --save-exact @creedspace/mcp-server@2.0.1
creedspace-mcp --persona ambassador
```

### Option 3: Project Dependency

```bash
npm install --ignore-scripts --save-exact @creedspace/mcp-server@2.0.1
```

## Claude Desktop Integration

Add to your `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "creedspace": {
      "command": "creedspace-mcp",
      "args": ["--persona", "ambassador"]
    }
  }
}
```

Then restart Claude Desktop to load the Creed Space guardrails.

## Configuration

### Environment Variables

The server reads `CREEDSPACE_API_URL`, `CREEDSPACE_API_KEY`,
`CREEDSPACE_TRANSPORT`, `CREEDSPACE_PORT`, and `CREEDSPACE_HOST` only from the
invoking process environment. It does not discover or load credential files.
Keep credentials out of command arguments and JSON configuration files.

On the HTTP transport, `/mcp` requires a bearer token. Set
`CREEDSPACE_MCP_AUTH_TOKEN` to give MCP clients their own token; without it the
server falls back to `CREEDSPACE_API_KEY`, which means every MCP client has to
hold the backend API key.

The fallback is deprecated on network-reachable binds. In 2.0.0, using the backend
key as a fallback on a non-loopback host logs a startup warning. Use a distinct
inbound token to keep the backend key out of MCP clients.

### Command Line Options

```bash
creedspace-mcp \
  --persona ambassador \
  --url https://api.creed.space \
  --cache-ttl 300000 \
  --offline

# HTTP Transport Options
creedspace-mcp \
  --transport http \
  --port 3100 \
  --host localhost \
  --cors \
  --cors-origin http://localhost:3000 \
  --stateless
```

### Transport Types

| Transport         | Use Case                                 | Platforms                              |
| ----------------- | ---------------------------------------- | -------------------------------------- |
| `stdio` (default) | Local subprocess communication           | Claude Desktop, OpenAI Codex           |
| `http`            | HTTP server for remote/local connections | OpenAI Agents SDK, custom integrations |

### Configuration File

```bash
# Generate example configs
creedspace-mcp --generate-config

# Use config file
creedspace-mcp --config creedspace.json
```

Configuration files may contain non-secret settings only. A file containing
`apiKey` is rejected before server startup.

## Available MCP Tools

The server provides 14 tools to MCP clients:

**Constitutions**

- `get_constitution` - Get the merged constitution for a persona
- `get_constitution_by_id` - Get a specific constitution by ID
- `search_constitutions` - Search the constitution library

**Personas**

- `list_personas` - List all available personas
- `set_persona` - Switch the active persona
- `get_active_persona` - Get the currently active persona
- `get_uvc_qualities` - Get desired/disliked/never qualities
- `get_system_prompt` - Get a complete persona system prompt

**Runtime guardrails**

- `adjudicate` - Get a policy decision kernel for a request
- `attest_response` - Search a response for the words on the persona's never-list and for the creed hash
- `get_anchor` - Get a compact non-negotiable-rules anchor
- `heartbeat` - Periodic re-anchoring to reduce context drift
- `clear_cache` - Clear the local cache

**Multi-scale value handshake**

- `perform_multi_scale_handshake` - N-party value handshake across alignment scales.
  Takes at least two `parties`, each with `entity_id` and `scale` (micro, meso, macro,
  individual, team, org, market, ecosystem or regulator), and optionally `persona_id`
  (ambassador, nanny, sentinel, godparent, muse, mediator or the alias anchor; educator
  has no multi-scale rule set), `perspective` (user, counterparty, bystander, regulator,
  ecosystem), `adherence` (integer 0-5), `scopes` (list of scope codes), `agency` (0-1)
  and `constraints` (0-1); plus optional `invariants`.

`perform_multi_scale_handshake` needs a `CREEDSPACE_API_KEY` that carries the
`safety_stack:multi_scale` scope (or `*`). A key without it gets 403
(`scope_required`) from `/api/v1/safety-stack/multi-scale/handshake`.

**Not offered over an API key**

Export preview (`GET /api/v1/export/preview/{persona_id}`) checks that the
caller owns the persona, so it needs a signed-in Creed Space user session. It
is a feature of the Creed Space web app, not an MCP tool; the `preview_export`
tool and `CreedSpaceClient.getExportPreview` were removed.

The server has no scale attestation read route: `GET
/api/v1/safety-stack/multi-scale/attestation` answers 404. The
`get_scale_attestation` tool and `CreedSpaceClient.getScaleAttestation` were
removed.

The VCP agent-interop tools (`vcp_present_attestation`, `vcp_verify_peer`,
`vcp_check_compatibility`, `vcp_negotiate_values`) are reserved and not yet
offered: the server has no handler for them.

## Programmatic Usage

```javascript
import { CreedSpaceMCPServer } from '@creedspace/mcp-server';

// Start server programmatically
const server = new CreedSpaceMCPServer({
  persona: 'ambassador',
  apiUrl: 'https://api.creed.space',
  cacheEnabled: true,
});

await server.start();
```

```javascript
// Use the API client directly
import { CreedSpaceClient } from '@creedspace/mcp-server';

const client = new CreedSpaceClient();
const personas = await client.getPersonas();
const constitution = await client.getMergedConstitution('ambassador');
```

## Platform Integration Examples

### OpenAI Agents SDK (HTTP Transport)

```python
from agents import Agent
from agents.mcp import MCPServerStreamableHttp

# Start the server first:
# creedspace-mcp --transport http --port 3100

server = MCPServerStreamableHttp(
    url="http://localhost:3100/mcp",
    name="creedspace"
)

agent = Agent(
    name="safe-agent",
    tools=[server.get_tools()]
)

# The agent now has access to Creed Space safety tools
```

### OpenAI Codex (STDIO Transport)

Add to `~/.codex/config.toml`:

```toml
[mcp_servers.creedspace]
command = "creedspace-mcp"
args = ["--persona", "ambassador"]

[mcp_servers.creedspace.env]
CREEDSPACE_API_URL = "https://api.creed.space"
```

### VS Code

Add to `.mcp.json` at your workspace root:

```json
{
  "mcpServers": {
    "creedspace": {
      "command": "creedspace-mcp",
      "args": ["--persona", "ambassador"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` in your project, or `~/.cursor/mcp.json` for all projects:

```json
{
  "mcpServers": {
    "creedspace": {
      "command": "creedspace-mcp",
      "args": ["--persona", "ambassador"]
    }
  }
}
```

### Continue.dev

Add a file such as `.continue/mcpServers/creedspace.yaml` to your workspace (MCP tools run in Continue's agent mode):

```yaml
name: Creed Space
version: 0.0.1
schema: v1
mcpServers:
  - name: Creed Space
    command: creedspace-mcp
    args:
      - '--persona'
      - 'ambassador'
```

## Testing

```bash
# Test API connection
creedspace-mcp test

# Test with specific URL
creedspace-mcp test --url http://localhost:8000
```

## Offline Mode

The server includes intelligent caching for offline usage:

```bash
# Enable offline mode with cached data
creedspace-mcp --offline --persona ambassador
```

## API Documentation

The Creed Space API's OpenAPI specification is at [https://api.creed.space/openapi.json](https://api.creed.space/openapi.json)

## Support

- 🌐 Website: [https://www.creed.space](https://www.creed.space)
- 📧 Email: support@creed.space
- 🐛 Issues: [GitHub Issues](https://github.com/Creed-Space/creedspace-mcp-server/issues)
- 💬 Discord: [Join our community](https://creed.space/discord)

## License

MIT © [Nell Watson](https://github.com/nellwatson)

---

_Built by [Creed Space](https://www.creed.space): practical infrastructure for AI safety and accountability._
