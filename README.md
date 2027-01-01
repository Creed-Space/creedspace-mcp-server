<a href="https://www.creed.space/"><img src="https://www.creed.space/brand/appicon-192.png" width="72" alt="Creed Space"></a>

# Creed Space MCP Server

Choose a persona, explore constitutions and review proposed actions against your values.

[![npm version](https://img.shields.io/npm/v/@creedspace/mcp-server.svg)](https://www.npmjs.com/package/@creedspace/mcp-server)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

[npm 2.0.1](https://www.npmjs.com/package/@creedspace/mcp-server/v/2.0.1) · [Official MCP Registry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Creed-Space%2Fcreedspace-mcp-server/versions/latest) · [Release and checksums](https://github.com/Creed-Space/creedspace-mcp-server/releases/tag/mcp-v2.0.1)

## Quick start

With Node.js 20 or later, install the exact release and start it over stdio.

```bash
npm install --global --ignore-scripts --save-exact @creedspace/mcp-server@2.0.1
creedspace-mcp --persona ambassador
```

For a desktop client that uses `mcpServers`, install the package once and let the client start the process with this configuration.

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

Try asking your assistant to list the available personas, select Ambassador and explain which rules apply to a draft reply. The client decides when to call each tool and how to act on the result.

## What's in 2.0.1

The server exposes 14 tools.

| Task | Tools |
| --- | --- |
| Select and inspect a persona | `list_personas`, `set_persona`, `get_active_persona`, `get_uvc_qualities`, `get_system_prompt` |
| Read and search constitutions | `get_constitution`, `get_constitution_by_id`, `search_constitutions` |
| Check a proposed action or draft reply | `adjudicate`, `attest_response` |
| Refresh the active rules and manage cached data | `get_anchor`, `heartbeat`, `clear_cache` |
| Compare values across parties | `perform_multi_scale_handshake` |

`attest_response` checks keywords against the persona's rules. Treat an unverified result as incomplete.

## Upgrading from 1.x

- Use `apiUrl` in configuration files. Supply `CREEDSPACE_API_KEY` through the parent process. Remove command-line and file-based keys. The server no longer loads `.env`.
- For HTTP, configure a separate `CREEDSPACE_MCP_AUTH_TOKEN`. Set the persona per stateful session or pass `persona_id` with each stateless call.
- Review the [migration guide](https://github.com/Creed-Space/creedspace-mcp-server/blob/mcp-v2.0.1/distribution/README.md#migrating-from-1x-to-20) for the two retired tools, schema changes and updated input requirements.

## Documentation and support

See the [2.0.1 client guide](https://github.com/Creed-Space/creedspace-mcp-server/blob/mcp-v2.0.1/distribution/README.md) for persona choices, HTTP setup, client examples and offline use. The [distribution directory](https://github.com/Creed-Space/creedspace-mcp-server/tree/mcp-v2.0.1/distribution) contains the released client. The root package remains a 1.x compatibility fixture. Its [archived guide](https://github.com/Creed-Space/creedspace-mcp-server/blob/6decd5f9bcbf864e0cc89eec9bd87feb7ff7cab7/README.md) applies only to that older code.

[Creed Space](https://www.creed.space/) · [Report an issue](https://github.com/Creed-Space/creedspace-mcp-server/issues) · [Contact support](mailto:support@creed.space)

## License

MIT © [Nell Watson](https://github.com/nellwatson)
