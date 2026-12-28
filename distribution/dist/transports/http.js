"use strict";
/**
 * HTTP Transport for Creed Space MCP Server
 *
 * Provides HTTP-based MCP transport using StreamableHTTPServerTransport from the MCP SDK.
 * This enables OpenAI Agents SDK, Codex, and other HTTP-based MCP clients to connect.
 */
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.startHttpTransport = startHttpTransport;
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const crypto_1 = require("crypto");
const streamableHttp_js_1 = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const loopback_js_1 = require("./loopback.js");
const DEFAULT_SESSION_IDLE_TIMEOUT_MS = 30 * 60_000;
function resolveSessionIdleTimeoutMs(configured) {
    if (configured !== undefined) {
        return Number.isFinite(configured) && configured > 0 ? configured : 0;
    }
    const fromEnv = Number.parseInt(process.env.CREEDSPACE_MCP_SESSION_IDLE_MS ?? '', 10);
    return Number.isFinite(fromEnv) && fromEnv >= 0 ? fromEnv : DEFAULT_SESSION_IDLE_TIMEOUT_MS;
}
/**
 * Constant-time bearer comparison. Hashing both sides first yields equal-length
 * buffers, so timingSafeEqual never throws on a length mismatch and the
 * comparison time does not depend on how much of the key an attacker guessed.
 */
function bearerMatches(token, apiKey) {
    const supplied = (0, crypto_1.createHash)('sha256').update(token, 'utf8').digest();
    const expected = (0, crypto_1.createHash)('sha256').update(apiKey, 'utf8').digest();
    return (0, crypto_1.timingSafeEqual)(supplied, expected);
}
/**
 * Returns the hostname of `url` when it is a loopback name (localhost,
 * 127.0.0.1 or [::1]) over http(s), else undefined. Used to validate Host and
 * Origin headers on key-free loopback binds.
 */
function loopbackHostname(url) {
    if (!url)
        return undefined;
    let parsed;
    try {
        parsed = new URL(url);
    }
    catch {
        return undefined;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return undefined;
    if (parsed.username || parsed.password || parsed.pathname !== '/')
        return undefined;
    return ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
        ? parsed.hostname
        : undefined;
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
async function startHttpTransport(serverOrFactory, config) {
    const sharedServer = typeof serverOrFactory === 'function' ? undefined : serverOrFactory;
    const createServer = sharedServer
        ? () => sharedServer
        : serverOrFactory;
    // Shared-instance stateless mode: chain requests so each connects only after
    // the previous one has closed its transport.
    let sharedServerQueue = Promise.resolve();
    // SECURITY: The Bearer-auth middleware below is only mounted when an apiKey is
    // configured. Without it, `/mcp` is fully unauthenticated, and CORS does not
    // protect non-browser HTTP clients. Refuse to start an unauthenticated server
    // on a network-reachable (non-loopback) host unless the operator explicitly
    // opts out via MCP_ALLOW_INSECURE_HTTP=true. Loopback binds remain key-free
    // for local development. Evaluated at call time so tests/operators can toggle.
    if (!config.apiKey &&
        !(0, loopback_js_1.isLoopbackHost)(config.host) &&
        process.env.MCP_ALLOW_INSECURE_HTTP !== 'true') {
        throw new Error(`Refusing to start the HTTP MCP transport on non-loopback host "${config.host}" ` +
            `without an API key: this would expose /mcp unauthenticated to the network. ` +
            `Set an inbound token (CREEDSPACE_MCP_AUTH_TOKEN), bind to a loopback address ` +
            `(127.0.0.1 / localhost / ::1), or set MCP_ALLOW_INSECURE_HTTP=true to opt out.`);
    }
    if (config.corsEnabled &&
        !config.apiKey &&
        (config.corsOrigins ?? []).length === 0 &&
        process.env.MCP_ALLOW_INSECURE_HTTP !== 'true') {
        throw new Error('Refusing to enable wildcard CORS without an API key. ' +
            'Set an API key, configure explicit CORS origins, or set ' +
            'MCP_ALLOW_INSECURE_HTTP=true to allow anonymous public access.');
    }
    const app = (0, express_1.default)();
    // Hardening for network-reachable HTTP exposure (Render / gateway-fronted).
    app.disable('x-powered-by');
    // Exactly one proxy sits in front of us (Render's load balancer / the gateway);
    // trust one hop so req.ip is the real client for rate limiting. Deliberately
    // NOT `true`, which would let any client spoof X-Forwarded-For and evade it.
    app.set('trust proxy', 1);
    // Minimal security headers appropriate for a JSON API (no HTML is served).
    app.use((_req, res, next) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        // The hosted deploy is HTTPS-only (the edge 301-redirects HTTP->HTTPS); pin
        // it so an on-path attacker cannot SSL-strip the first request. Browsers
        // ignore this header over plain HTTP, so it is harmless for local dev.
        res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
        next();
    });
    // SECURITY (DNS rebinding): a loopback bind may run without an API key, so a
    // web page whose hostname re-resolves to 127.0.0.1 could otherwise drive /mcp
    // as a same-origin request. Accept only loopback Host headers and, when a
    // browser sends Origin, only loopback or explicitly configured origins.
    // With an apiKey, bearer auth already stops a rebound page, and a local
    // reverse proxy may legitimately forward the public Host.
    if ((0, loopback_js_1.isLoopbackHost)(config.host) && !config.apiKey) {
        const allowedOrigins = new Set(config.corsOrigins ?? []);
        app.use((req, res, next) => {
            const reject = (message) => {
                res.status(403).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });
            };
            const hostname = loopbackHostname(req.headers.host ? `http://${req.headers.host}` : undefined);
            if (!hostname) {
                reject('Invalid Host header');
                return;
            }
            const origin = req.headers.origin;
            if (origin !== undefined && !allowedOrigins.has(origin) && !loopbackHostname(origin)) {
                reject('Invalid Origin header');
                return;
            }
            next();
        });
    }
    // Parse JSON bodies with an explicit size cap to reject oversized-payload abuse.
    app.use(express_1.default.json({ limit: process.env.CREEDSPACE_MAX_BODY || '1mb' }));
    // CORS configuration
    if (config.corsEnabled) {
        const corsOptions = {
            origin: config.corsOrigins,
            methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
            allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Last-Event-ID'],
            exposedHeaders: ['Mcp-Session-Id'],
            credentials: Boolean(config.apiKey && config.corsOrigins?.length),
        };
        app.use((0, cors_1.default)(corsOptions));
    }
    // Bearer token authentication middleware
    if (config.apiKey) {
        app.use((req, res, next) => {
            // Skip auth for OPTIONS requests (CORS preflight)
            if (req.method === 'OPTIONS') {
                return next();
            }
            const authHeader = req.headers.authorization;
            if (!authHeader?.startsWith('Bearer ')) {
                res.status(401).json({ error: 'Missing or invalid Authorization header' });
                return;
            }
            const token = authHeader.slice(7);
            if (!bearerMatches(token, config.apiKey)) {
                res.status(403).json({ error: 'Invalid API key' });
                return;
            }
            next();
        });
    }
    // Session management for stateful mode
    const transports = new Map();
    const sessionLastSeen = new Map();
    const sessionOpenResponses = new Map();
    // Reap idle sessions so an abandoned client cannot pin memory (or, with a
    // shared Server instance, the only connection slot) until restart.
    const sessionIdleTimeoutMs = config.stateless
        ? 0
        : resolveSessionIdleTimeoutMs(config.sessionIdleTimeoutMs);
    let idleReaper;
    if (sessionIdleTimeoutMs > 0) {
        idleReaper = setInterval(() => {
            const cutoff = Date.now() - sessionIdleTimeoutMs;
            for (const [sid, lastSeen] of sessionLastSeen) {
                if (lastSeen >= cutoff || (sessionOpenResponses.get(sid) ?? 0) > 0) {
                    continue;
                }
                const stale = transports.get(sid);
                transports.delete(sid);
                sessionLastSeen.delete(sid);
                console.error(`[HTTP] Session idle-reaped: ${sid}`);
                stale?.close().catch((err) => {
                    console.error('[HTTP] Failed to close idle session:', err?.message ?? err);
                });
            }
        }, Math.max(50, Math.min(sessionIdleTimeoutMs, 60_000)));
        idleReaper.unref();
    }
    // Health check endpoint
    app.get('/health', (_req, res) => {
        res.json({
            status: 'ok',
            service: 'creedspace-mcp-server',
            transport: 'http',
            sessions: transports.size,
        });
    });
    // Per-IP rate limit on the MCP endpoint. In-memory store: correct for a single
    // instance (our deploy); horizontal scale-out would need a shared store. The
    // /health route is intentionally left unlimited so platform probes never trip
    // it. Override the ceiling via CREEDSPACE_RATE_LIMIT (requests/minute/IP).
    const parsedLimit = Number.parseInt(process.env.CREEDSPACE_RATE_LIMIT ?? '', 10);
    const mcpRateLimiter = (0, express_rate_limit_1.default)({
        windowMs: 60_000,
        limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 120,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        message: {
            jsonrpc: '2.0',
            error: { code: -32029, message: 'Rate limit exceeded — slow down and retry shortly.' },
            id: null,
        },
    });
    // MCP endpoint - handles all MCP protocol messages
    app.all('/mcp', mcpRateLimiter, async (req, res) => {
        try {
            // In stateless mode there is no session, so GET (the server->client SSE
            // notification stream) and DELETE (session teardown) have no meaning. Left
            // to fall through, a GET holds an idle event-stream open indefinitely — an
            // unauthenticated connection-exhaustion vector — so accept only POST here.
            if (config.stateless && req.method !== 'POST') {
                res
                    .status(405)
                    .set('Allow', 'POST')
                    .json({
                    jsonrpc: '2.0',
                    error: { code: -32600, message: 'Only POST is supported in stateless mode' },
                    id: null,
                });
                return;
            }
            const sessionId = req.headers['mcp-session-id'];
            // For stateless mode, create a new transport (and Server) for each request
            if (config.stateless) {
                const handleStateless = async () => {
                    const transport = new streamableHttp_js_1.StreamableHTTPServerTransport({
                        sessionIdGenerator: undefined, // Stateless mode
                        enableJsonResponse: config.enableJsonResponse ?? true,
                    });
                    const server = createServer();
                    await server.connect(transport);
                    try {
                        await transport.handleRequest(req, res, req.body);
                    }
                    finally {
                        // Closing the transport also detaches the Server from it.
                        await transport.close();
                    }
                };
                if (sharedServer) {
                    const run = sharedServerQueue.then(handleStateless);
                    sharedServerQueue = run.catch(() => undefined);
                    await run;
                }
                else {
                    await handleStateless();
                }
                return;
            }
            // Stateful mode - reuse or create transport per session
            let transport;
            const existing = sessionId ? transports.get(sessionId) : undefined;
            if (sessionId && existing) {
                // Reuse existing transport
                transport = existing;
                sessionLastSeen.set(sessionId, Date.now());
                // A response still open (notably the GET event stream) means the
                // client is present, so the session must not be idle-reaped under it.
                // The idle clock restarts when the response closes.
                sessionOpenResponses.set(sessionId, (sessionOpenResponses.get(sessionId) ?? 0) + 1);
                res.once('close', () => {
                    const open = (sessionOpenResponses.get(sessionId) ?? 1) - 1;
                    if (open > 0) {
                        sessionOpenResponses.set(sessionId, open);
                    }
                    else {
                        sessionOpenResponses.delete(sessionId);
                    }
                    if (sessionLastSeen.has(sessionId)) {
                        sessionLastSeen.set(sessionId, Date.now());
                    }
                });
            }
            else if (!sessionId && isInitializeRequest(req.body)) {
                // A shared Server instance can hold only one transport. Answer a clear
                // 503 instead of letting connect() throw into a generic 500. The check
                // and the connect() below run without an intervening await, so two
                // concurrent initializes cannot both pass it.
                if (sharedServer?.transport) {
                    res.status(503).json({
                        jsonrpc: '2.0',
                        error: {
                            code: -32000,
                            message: 'This MCP server is configured for a single session and one is already open. ' +
                                'Retry after it closes.',
                        },
                        id: null,
                    });
                    return;
                }
                // Create new transport (and Server) for initialization
                const newTransport = new streamableHttp_js_1.StreamableHTTPServerTransport({
                    sessionIdGenerator: () => (0, crypto_1.randomUUID)(),
                    enableJsonResponse: config.enableJsonResponse ?? true,
                    onsessioninitialized: (sid) => {
                        transports.set(sid, newTransport);
                        sessionLastSeen.set(sid, Date.now());
                        console.error(`[HTTP] Session initialized: ${sid}`);
                    },
                    onsessionclosed: (sid) => {
                        transports.delete(sid);
                        sessionLastSeen.delete(sid);
                        console.error(`[HTTP] Session closed: ${sid}`);
                    },
                });
                // However the transport closes (DELETE, idle reap, shutdown), drop it
                // from the session map. Server.connect chains this handler.
                newTransport.onclose = () => {
                    const sid = newTransport.sessionId;
                    if (sid) {
                        transports.delete(sid);
                        sessionLastSeen.delete(sid);
                    }
                };
                await createServer().connect(newTransport);
                try {
                    await newTransport.handleRequest(req, res, req.body);
                }
                finally {
                    // A failed initialize never registers a session; release its Server.
                    if (!newTransport.sessionId || !transports.has(newTransport.sessionId)) {
                        await newTransport.close();
                    }
                }
                return;
            }
            else if (sessionId) {
                // Session not found
                res.status(404).json({ error: 'Session not found' });
                return;
            }
            else {
                // Non-init request without session
                res.status(400).json({ error: 'Session ID required for non-initialization requests' });
                return;
            }
            await transport.handleRequest(req, res, req.body);
        }
        catch (err) {
            // Never let a handler throw escape: an unhandled promise rejection makes
            // cli.ts call process.exit(1), taking the whole public server down for
            // every client (a worse DoS than the idle-SSE hold). Log and, if the
            // response has not started, return a clean JSON-RPC 500 with no stack.
            console.error('[HTTP] /mcp handler error:', err?.message ?? err);
            if (!res.headersSent) {
                res.status(500).json({
                    jsonrpc: '2.0',
                    error: { code: -32603, message: 'Internal server error' },
                    id: null,
                });
            }
        }
    });
    // Error handler — MUST be registered last. Maps body-parser and any unhandled
    // errors to clean JSON-RPC responses so we never leak a stack trace or the
    // server's install paths (CWE-209) — independent of NODE_ENV, which the
    // default Express handler relies on. Express only invokes 4-arg middleware on
    // error.
    app.use((err, _req, res, next) => {
        if (res.headersSent) {
            next(err);
            return;
        }
        const type = err?.type;
        if (type === 'entity.parse.failed') {
            res.status(400).json({
                jsonrpc: '2.0',
                error: { code: -32700, message: 'Parse error: request body is not valid JSON' },
                id: null,
            });
            return;
        }
        if (type === 'entity.too.large') {
            res.status(413).json({
                jsonrpc: '2.0',
                error: { code: -32600, message: 'Request payload too large' },
                id: null,
            });
            return;
        }
        console.error('[HTTP] Unhandled request error:', err?.message ?? err);
        res.status(500).json({
            jsonrpc: '2.0',
            error: { code: -32603, message: 'Internal server error' },
            id: null,
        });
    });
    // Start HTTP server
    return new Promise((resolve, reject) => {
        const httpServer = app.listen(config.port, config.host, () => {
            console.error(`[HTTP] Creed Space MCP Server listening on http://${config.host}:${config.port}`);
            console.error(`[HTTP] MCP endpoint: http://${config.host}:${config.port}/mcp`);
            console.error(`[HTTP] Health check: http://${config.host}:${config.port}/health`);
            resolve({
                port: config.port,
                host: config.host,
                close: async () => {
                    if (idleReaper) {
                        clearInterval(idleReaper);
                    }
                    // Close all active transports
                    for (const transport of [...transports.values()]) {
                        await transport.close();
                    }
                    transports.clear();
                    sessionLastSeen.clear();
                    // Close HTTP server
                    return new Promise((resolveClose, rejectClose) => {
                        httpServer.close((err) => {
                            if (err) {
                                rejectClose(err);
                            }
                            else {
                                console.error('[HTTP] Server closed');
                                resolveClose();
                            }
                        });
                    });
                },
            });
        });
        httpServer.on('error', (err) => {
            console.error('[HTTP] Server error:', err);
            reject(err);
        });
    });
}
/**
 * Helper to check if a request body is an MCP initialize request
 */
function isInitializeRequest(body) {
    if (typeof body !== 'object' || body === null) {
        return false;
    }
    const msg = body;
    return msg.method === 'initialize' && msg.jsonrpc === '2.0';
}
