"use strict";
/**
 * Transport modules for Creed Space MCP Server
 *
 * Exports different transport implementations for MCP communication:
 * - stdio: Standard input/output (default, for Claude Desktop)
 * - http: HTTP/Streamable HTTP (for OpenAI Agents SDK, Codex)
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SSEServerTransport = exports.StreamableHTTPServerTransport = exports.StdioServerTransport = exports.startHttpTransport = void 0;
var http_js_1 = require("./http.js");
Object.defineProperty(exports, "startHttpTransport", { enumerable: true, get: function () { return http_js_1.startHttpTransport; } });
// Re-export SDK transports for convenience
var stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
Object.defineProperty(exports, "StdioServerTransport", { enumerable: true, get: function () { return stdio_js_1.StdioServerTransport; } });
var streamableHttp_js_1 = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
Object.defineProperty(exports, "StreamableHTTPServerTransport", { enumerable: true, get: function () { return streamableHttp_js_1.StreamableHTTPServerTransport; } });
var sse_js_1 = require("@modelcontextprotocol/sdk/server/sse.js");
Object.defineProperty(exports, "SSEServerTransport", { enumerable: true, get: function () { return sse_js_1.SSEServerTransport; } });
