/**
 * HTTP Transport for Creed Space MCP Server
 *
 * Provides HTTP-based MCP transport using StreamableHTTPServerTransport from the MCP SDK.
 * This enables OpenAI Agents SDK, Codex, and other HTTP-based MCP clients to connect.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
export interface HttpTransportConfig {
    port: number;
    host: string;
    corsEnabled: boolean;
    corsOrigins?: string[];
    enableJsonResponse?: boolean;
    apiKey?: string;
    stateless?: boolean;
    /**
     * Stateful mode only: close a session that has seen no request for this many
     * milliseconds, so a client that disconnects without DELETE cannot hold its
     * session (and its MCP Server) until restart. Defaults to
     * CREEDSPACE_MCP_SESSION_IDLE_MS, else 30 minutes. 0 disables reaping.
     */
    sessionIdleTimeoutMs?: number;
}
/**
 * Builds a fresh, fully configured MCP Server. The SDK's Protocol.connect
 * throws "Already connected to a transport" when one Server is attached to a
 * second transport, so the HTTP transport needs one Server per transport: one
 * per request in stateless mode, one per session in stateful mode.
 */
export type McpServerFactory = () => Server;
export interface HttpTransportHandle {
    close: () => Promise<void>;
    port: number;
    host: string;
}
/**
 * Creates and starts an HTTP server for MCP transport.
 *
 * @param serverOrFactory - Preferably a factory returning a fresh MCP Server,
 *   called once per transport so concurrent requests and multiple sessions each
 *   get their own Server. A single Server instance is still accepted for
 *   compatibility, but can only serve one transport at a time: stateless
 *   requests are then processed one after another, and stateful mode serves
 *   one session at a time (a second initialize gets a 503 until the first
 *   session closes or idles out).
 * @param config - HTTP transport configuration
 * @returns Handle to control the HTTP server
 */
export declare function startHttpTransport(serverOrFactory: Server | McpServerFactory, config: HttpTransportConfig): Promise<HttpTransportHandle>;
