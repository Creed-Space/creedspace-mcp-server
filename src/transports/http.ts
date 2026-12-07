/**
 * HTTP Transport for Creed Space MCP Server
 *
 * Provides HTTP-based MCP transport using StreamableHTTPServerTransport from the MCP SDK.
 * This enables OpenAI Agents SDK, Codex, and other HTTP-based MCP clients to connect.
 */

import express, { Application, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

export interface HttpTransportConfig {
  port: number;
  host: string;
  corsEnabled: boolean;
  corsOrigins?: string[];
  enableJsonResponse?: boolean;
  apiKey?: string;
  stateless?: boolean;
  createServer?: () => Server;
  maxSessions?: number;
  sessionIdleTtlMs?: number;
}

export interface HttpTransportHandle {
  close: () => Promise<void>;
  port: number;
  host: string;
}

interface SessionEntry {
  transport: StreamableHTTPServerTransport;
  mcpServer: Server;
  lastSeenAt: number;
}

/**
 * Creates and starts an HTTP server for MCP transport.
 *
 * @param server - The MCP Server instance to connect
 * @param config - HTTP transport configuration
 * @returns Handle to control the HTTP server
 */
/**
 * Hostnames/addresses that bind only the local loopback interface. Binding to
 * one of these keeps the server unreachable from other machines, so running
 * without an API key is acceptable for local development.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Returns true when `host` binds only the loopback interface. Unknown,
 * empty, or undefined hosts are treated as NON-loopback (fail closed) so a
 * misconfiguration cannot silently expose an unauthenticated endpoint.
 * Note: all-interface binds (`0.0.0.0`, `::`) are deliberately NOT loopback.
 */
function isLoopbackHost(host: string | undefined): boolean {
  return LOOPBACK_HOSTS.has((host ?? '').trim().toLowerCase());
}

/**
 * Constant-time API key check over fixed-length SHA-256 digests so comparison
 * latency does not leak either the expected secret's bytes or its length.
 */
function isValidApiKey(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export async function startHttpTransport(
  serverOrFactory: Server | (() => Server),
  config: HttpTransportConfig
): Promise<HttpTransportHandle> {
  const resolveServer = (): Server => {
    if (config.createServer) {
      return config.createServer();
    }
    return typeof serverOrFactory === 'function' ? serverOrFactory() : serverOrFactory;
  };
  // SECURITY: The Bearer-auth middleware below is only mounted when an apiKey is
  // configured. Without it, `/mcp` is fully unauthenticated, and CORS does not
  // protect non-browser HTTP clients. Refuse to start an unauthenticated server
  // on a network-reachable (non-loopback) host unless the operator explicitly
  // opts out via MCP_ALLOW_INSECURE_HTTP=true. Loopback binds remain key-free
  // for local development. Evaluated at call time so tests/operators can toggle.
  if (
    !config.apiKey &&
    !isLoopbackHost(config.host) &&
    process.env.MCP_ALLOW_INSECURE_HTTP !== 'true'
  ) {
    throw new Error(
      `Refusing to start the HTTP MCP transport on non-loopback host "${config.host}" ` +
        `without an API key: this would expose /mcp unauthenticated to the network. ` +
        `Set an API key (e.g. CREEDSPACE_API_KEY), bind to a loopback address ` +
        `(127.0.0.1 / localhost / ::1), or set MCP_ALLOW_INSECURE_HTTP=true to opt out.`
    );
  }
  if (
    config.corsEnabled &&
    !config.apiKey &&
    (config.corsOrigins ?? []).length === 0 &&
    process.env.MCP_ALLOW_INSECURE_HTTP !== 'true'
  ) {
    throw new Error(
      'Refusing to enable wildcard CORS without an API key. ' +
        'Set an API key, configure explicit CORS origins, or set ' +
        'MCP_ALLOW_INSECURE_HTTP=true to allow anonymous public access.'
    );
  }

  const app: Application = express();

  // Hardening for network-reachable HTTP exposure (Render / gateway-fronted).
  app.disable('x-powered-by');
  // Exactly one proxy sits in front of us (Render's load balancer / the gateway);
  // trust one hop so req.ip is the real client for rate limiting. Deliberately
  // NOT `true`, which would let any client spoof X-Forwarded-For and evade it.
  app.set('trust proxy', 1);

  // Minimal security headers appropriate for a JSON API (no HTML is served).
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    // The hosted deploy is HTTPS-only (the edge 301-redirects HTTP->HTTPS); pin
    // it so an on-path attacker cannot SSL-strip the first request. Browsers
    // ignore this header over plain HTTP, so it is harmless for local dev.
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    next();
  });

  // Parse JSON bodies with an explicit size cap to reject oversized-payload abuse.
  app.use(express.json({ limit: process.env.CREEDSPACE_MAX_BODY || '1mb' }));

  // CORS configuration
  if (config.corsEnabled) {
    const corsOptions: cors.CorsOptions = {
      origin: config.corsOrigins,
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Last-Event-ID'],
      exposedHeaders: ['Mcp-Session-Id'],
      credentials: Boolean(config.apiKey && config.corsOrigins?.length),
    };
    app.use(cors(corsOptions));
  }

  // Bearer token authentication middleware
  if (config.apiKey) {
    const expectedApiKey = config.apiKey;
    app.use((req: Request, res: Response, next: NextFunction) => {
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
      if (!isValidApiKey(token, expectedApiKey)) {
        res.status(403).json({ error: 'Invalid API key' });
        return;
      }

      next();
    });
  }

  // Bounded session management with idle eviction for stateful mode
  const parsedMaxSessions = Number.parseInt(process.env.CREEDSPACE_MAX_SESSIONS ?? '', 10);
  const maxSessions =
    config.maxSessions ??
    (Number.isFinite(parsedMaxSessions) && parsedMaxSessions > 0 ? parsedMaxSessions : 1000);
  const parsedSessionTtl = Number.parseInt(process.env.CREEDSPACE_SESSION_TTL_MS ?? '', 10);
  const sessionIdleTtlMs =
    config.sessionIdleTtlMs ??
    (Number.isFinite(parsedSessionTtl) && parsedSessionTtl > 0 ? parsedSessionTtl : 30 * 60_000);

  const sessions = new Map<string, SessionEntry>();

  const evictExpiredSessions = async (now: number): Promise<void> => {
    const expiredIds: string[] = [];
    for (const [sid, entry] of sessions.entries()) {
      if (now - entry.lastSeenAt > sessionIdleTtlMs) {
        expiredIds.push(sid);
      }
    }
    for (const sid of expiredIds) {
      const entry = sessions.get(sid);
      sessions.delete(sid);
      if (entry) {
        await entry.transport.close().catch(() => undefined);
      }
    }
  };

  // Health check endpoint
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'creedspace-mcp-server',
      transport: 'http',
      sessions: sessions.size,
    });
  });

  // Per-IP rate limit on the MCP endpoint. In-memory store: correct for a single
  // instance (our deploy); horizontal scale-out would need a shared store. The
  // /health route is intentionally left unlimited so platform probes never trip
  // it. Override the ceiling via CREEDSPACE_RATE_LIMIT (requests/minute/IP).
  const parsedLimit = Number.parseInt(process.env.CREEDSPACE_RATE_LIMIT ?? '', 10);
  const mcpRateLimiter = rateLimit({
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
  app.all('/mcp', mcpRateLimiter, async (req: Request, res: Response) => {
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

      const sessionId = req.headers['mcp-session-id'] as string | undefined;

      // For stateless mode, bind an isolated Server + transport per request so
      // overlapping requests never collide on a shared Protocol connection.
      if (config.stateless) {
        const requestServer = resolveServer();
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined, // Stateless mode
          enableJsonResponse: config.enableJsonResponse ?? true,
        });

        await requestServer.connect(transport);

        try {
          await transport.handleRequest(req, res, req.body);
        } finally {
          await transport.close().catch(() => undefined);
        }
        return;
      }

      // Stateful mode - evict idle sessions and reuse or create per-session Server + transport
      const now = Date.now();
      await evictExpiredSessions(now);

      let transport: StreamableHTTPServerTransport;

      if (sessionId && sessions.has(sessionId)) {
        // Reuse existing transport
        const existing = sessions.get(sessionId)!;
        existing.lastSeenAt = now;
        transport = existing.transport;
      } else if (!sessionId && isInitializeRequest(req.body)) {
        if (sessions.size >= maxSessions) {
          res.status(503).json({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Too many active MCP sessions; retry shortly' },
            id: null,
          });
          return;
        }

        // Create an isolated MCP Server + transport for initialization
        const sessionServer = resolveServer();
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          enableJsonResponse: config.enableJsonResponse ?? true,
          onsessioninitialized: (sid) => {
            sessions.set(sid, {
              transport,
              mcpServer: sessionServer,
              lastSeenAt: Date.now(),
            });
            console.error(`[HTTP] Session initialized: ${sid}`);
          },
          onsessionclosed: (sid) => {
            sessions.delete(sid);
            console.error(`[HTTP] Session closed: ${sid}`);
          },
        });

        await sessionServer.connect(transport);
      } else if (sessionId) {
        // Session not found
        res.status(404).json({ error: 'Session not found' });
        return;
      } else {
        // Non-init request without session
        res.status(400).json({ error: 'Session ID required for non-initialization requests' });
        return;
      }

      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      // Never let a handler throw escape: an unhandled promise rejection makes
      // cli.ts call process.exit(1), taking the whole public server down for
      // every client (a worse DoS than the idle-SSE hold). Log and, if the
      // response has not started, return a clean JSON-RPC 500 with no stack.
      console.error('[HTTP] /mcp handler error:', (err as Error)?.message ?? err);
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
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const type = (err as { type?: string } | null)?.type;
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
    console.error('[HTTP] Unhandled request error:', (err as Error)?.message ?? err);
    res.status(500).json({
      jsonrpc: '2.0',
      error: { code: -32603, message: 'Internal server error' },
      id: null,
    });
  });

  // Start HTTP server
  return new Promise((resolve, reject) => {
    const httpServer = app.listen(config.port, config.host, () => {
      console.error(
        `[HTTP] Creed Space MCP Server listening on http://${config.host}:${config.port}`
      );
      console.error(`[HTTP] MCP endpoint: http://${config.host}:${config.port}/mcp`);
      console.error(`[HTTP] Health check: http://${config.host}:${config.port}/health`);

      resolve({
        port: config.port,
        host: config.host,
        close: async () => {
          // Close all active session transports
          for (const entry of sessions.values()) {
            await entry.transport.close().catch(() => undefined);
          }
          sessions.clear();

          // Close HTTP server
          return new Promise<void>((resolveClose, rejectClose) => {
            httpServer.close((err) => {
              if (err) {
                rejectClose(err);
              } else {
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
function isInitializeRequest(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  const msg = body as Record<string, unknown>;
  return msg.method === 'initialize' && msg.jsonrpc === '2.0';
}
