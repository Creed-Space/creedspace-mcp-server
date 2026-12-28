export { CreedSpaceMCPServer } from './server.js';
export { CreedSpaceClient } from './api-client.js';
export { CREEDSPACE_TOOLS } from './tools.js';
export * from './types.js';
export * from './version.js';
export * from './validation.js';
export * from './transports/index.js';
export declare function startCreedSpaceServer(options?: {
    persona?: string;
    apiUrl?: string;
    apiKey?: string;
    transport?: 'stdio' | 'http';
    port?: number;
    host?: string;
}): Promise<void>;
