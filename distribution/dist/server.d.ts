import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CreedSpaceConfig } from './types.js';
export declare class CreedSpaceMCPServer {
    private server;
    private client;
    private currentPersona;
    private activeConstitutions;
    private transportType;
    private httpConfig;
    private httpHandle?;
    constructor(config?: Partial<CreedSpaceConfig>);
    /**
     * Build a fresh SDK Server with this instance's handlers registered.
     * The handlers share this instance's API client (and its cache); the active
     * persona is held per Server, so it never leaks between connections.
     */
    private createMcpServer;
    private setupHandlers;
    start(): Promise<void>;
    stop(): Promise<void>;
    /**
     * The bearer token /mcp requires: http.authToken, then
     * CREEDSPACE_MCP_AUTH_TOKEN, then (deprecated compatibility) the backend API
     * key. Reusing the backend key means every MCP client must hold it.
     */
    private inboundAuthToken;
    private explicitInboundAuthToken;
    /**
     * Deprecation: on a network-reachable bind, /mcp guarded by the
     * backend CREEDSPACE_API_KEY hands that key to every MCP client. Logged once
     * per start. Version 2.0.0 retains this fallback.
     * Loopback binds stay key-free by design, so they are not warned.
     */
    private warnIfBackendKeyGuardsNetworkBind;
    private isStatelessHttp;
    getServer(): Server;
}
