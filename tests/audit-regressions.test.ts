import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { CreedSpaceMCPServer } from '../src/server';
import { CreedSpaceClient } from '../src/api-client';
import { CREEDSPACE_TOOLS } from '../src/tools';
import { MCP_SERVER_VERSION } from '../src/version';
import { startHttpTransport, type HttpTransportHandle } from '../src/transports/http';

let nextAuditPort = 32400;

function createTestMcpServer(delayMs = 25): Server {
  const srv = new Server(
    { name: 'creedspace-concurrency-test', version: MCP_SERVER_VERSION },
    { capabilities: { tools: {} } }
  );
  srv.setRequestHandler(ListToolsRequestSchema, async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return { tools: CREEDSPACE_TOOLS };
  });
  srv.setRequestHandler(CallToolRequestSchema, async (req) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      content: [{ type: 'text', text: JSON.stringify({ echoed: req.params.name }) }],
      structuredContent: { echoed: req.params.name },
    };
  });
  return srv;
}

describe('Audit Regression Suite', () => {
  let handle: HttpTransportHandle | undefined;
  let mcpServer: CreedSpaceMCPServer | undefined;
  let restoreConsoleError: () => void = () => {};
  let restoreConsoleWarn: () => void = () => {};
  const originalFetch = global.fetch;
  const originalApiUrl = process.env.CREEDSPACE_API_URL;
  const originalApiKey = process.env.CREEDSPACE_API_KEY;

  type FetchInput = Parameters<typeof fetch>[0];
  type FetchInit = Parameters<typeof fetch>[1];

  function mockUpstreamFetch(
    handler: (input: FetchInput, init?: FetchInit) => Promise<Response>
  ): typeof fetch {
    return (async (input: FetchInput, init?: FetchInit) => {
      const u =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (u.startsWith('http://127.0.0.1:') || u.startsWith('http://localhost:')) {
        return originalFetch(input, init);
      }
      return handler(input, init);
    }) as typeof fetch;
  }

  beforeEach(() => {
    delete process.env.CREEDSPACE_API_URL;
    delete process.env.CREEDSPACE_API_KEY;
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    restoreConsoleError = () => errSpy.mockRestore();
    restoreConsoleWarn = () => warnSpy.mockRestore();
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    if (originalApiUrl === undefined) {
      delete process.env.CREEDSPACE_API_URL;
    } else {
      process.env.CREEDSPACE_API_URL = originalApiUrl;
    }
    if (originalApiKey === undefined) {
      delete process.env.CREEDSPACE_API_KEY;
    } else {
      process.env.CREEDSPACE_API_KEY = originalApiKey;
    }
    if (handle) {
      await handle.close();
      handle = undefined;
    }
    if (mcpServer) {
      await mcpServer.stop();
      mcpServer = undefined;
    }
    restoreConsoleError();
    restoreConsoleWarn();
  });

  describe('HTTP MCP transport concurrency and session safety', () => {
    it('handles overlapping concurrent POST /mcp requests in stateless mode without Server transport collisions', async () => {
      const port = nextAuditPort++;
      handle = await startHttpTransport(() => createTestMcpServer(30), {
        port,
        host: '127.0.0.1',
        corsEnabled: false,
        stateless: true,
        enableJsonResponse: true,
      });

      const responses = await Promise.all(
        Array.from({ length: 6 }, (_, idx) =>
          fetch(`http://127.0.0.1:${port}/mcp`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: idx + 1,
              method: 'tools/list',
              params: {},
            }),
          })
        )
      );

      for (const res of responses) {
        expect(res.status).toBe(200);
        const body = (await res.json()) as { result?: { tools?: unknown[] } };
        expect(body.result?.tools?.length).toBe(CREEDSPACE_TOOLS.length);
      }
    });

    it('supports multiple concurrent stateful MCP sessions, enforces maxSessions, and evicts idle sessions', async () => {
      const port = nextAuditPort++;
      handle = await startHttpTransport(() => createTestMcpServer(10), {
        port,
        host: '127.0.0.1',
        corsEnabled: false,
        stateless: false,
        enableJsonResponse: true,
        maxSessions: 2,
        sessionIdleTtlMs: 80,
      });

      const initPayload = (id: number) => ({
        jsonrpc: '2.0',
        id,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: `client-${id}`, version: '1.0.0' },
        },
      });

      const [init1, init2] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify(initPayload(1)),
        }),
        fetch(`http://127.0.0.1:${port}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify(initPayload(2)),
        }),
      ]);

      expect(init1.status).toBe(200);
      expect(init2.status).toBe(200);
      const sid1 = init1.headers.get('mcp-session-id');
      const sid2 = init2.headers.get('mcp-session-id');
      expect(sid1).toBeTruthy();
      expect(sid2).toBeTruthy();
      expect(sid1).not.toBe(sid2);

      // Third concurrent session exceeds maxSessions=2 -> 503
      const init3 = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(initPayload(3)),
      });
      expect(init3.status).toBe(503);

      // Wait for idle TTL expiry (80ms), then a new session can initialize cleanly
      await new Promise((resolve) => setTimeout(resolve, 110));
      const initAfterEviction = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify(initPayload(4)),
      });
      expect(initAfterEviction.status).toBe(200);
    });

    it('authenticates valid Bearer tokens and rejects mismatched length or content tokens', async () => {
      const port = nextAuditPort++;
      const apiKey = 'cs_live_constant_time_secret_key';
      handle = await startHttpTransport(() => createTestMcpServer(1), {
        port,
        host: '127.0.0.1',
        corsEnabled: false,
        stateless: true,
        enableJsonResponse: true,
        apiKey,
      });

      const okRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      expect(okRes.status).toBe(200);

      const sameLenWrongRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer cs_live_constant_time_secret_keX',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
      });
      expect(sameLenWrongRes.status).toBe(403);
    });
  });

  describe('CreedSpaceClient caching, plain-text constitutions, and export payload', () => {
    it('isolates cached GET responses by X-Persona-ID header', async () => {
      const fetchMock = jest.fn(async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const rawHeaders = init?.headers;
        const personaHeader =
          rawHeaders instanceof Headers
            ? rawHeaders.get('X-Persona-ID')
            : (rawHeaders as Record<string, string> | undefined)?.['X-Persona-ID'];
        if (u.endsWith('/api/v1/mcp/constitution')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              constitution: {
                content: `Rules for ${personaHeader}`,
                rule_count: 3,
              },
              constitutions: [],
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            personas: [
              {
                id: 'ambassador',
                name: 'Ambassador',
                icon: '🤝',
                description: 'A',
                isActive: true,
              },
              { id: 'nanny', name: 'Nanny', icon: '👶', description: 'N', isActive: true },
            ],
          }),
        } as unknown as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const client = new CreedSpaceClient({ apiUrl: 'https://api.creed.space/' });
      const ambassador = await client.getMergedConstitution('ambassador');
      const nanny = await client.getMergedConstitution('nanny');

      expect(ambassador.mergedContent).toBe('Rules for ambassador');
      expect(nanny.mergedContent).toBe('Rules for nanny');
      // Trailing slash stripped cleanly
      expect(fetchMock.mock.calls[0][0]).toBe('https://api.creed.space/api/v1/mcp/constitution');
    });

    it('parses text/plain Markdown constitution responses without JSON SyntaxError', async () => {
      const fetchMock = jest.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/api/v1/constitutions')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ directories: [] }),
          } as unknown as Response;
        }
        if (u.endsWith('/api/v1/personas/list')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({
              personas: [
                { id: 'mediator', name: 'Mediator', icon: '⚖️', description: 'M', isActive: true },
              ],
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/plain; charset=utf-8' }),
          text: async () => '# Real Markdown Constitution\n1. Uphold procedural fairness.',
          json: async () => {
            throw new SyntaxError('Unexpected token # in JSON');
          },
        } as unknown as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const client = new CreedSpaceClient({ apiUrl: 'https://api.creed.space' });
      const constitutions = await client.getConstitutions('mediator');

      expect(constitutions.length).toBeGreaterThanOrEqual(2);
      expect(constitutions[0].content).toContain('# Real Markdown Constitution');
    });

    it('forwards selectedConstitutionIds and inclusion flags in getExportPreview POST body', async () => {
      const fetchMock = jest.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json', ETag: '"post-etag"' }),
        json: async () => ({ preview: '# Exported Preview' }),
      }));
      global.fetch = fetchMock as unknown as typeof fetch;

      const client = new CreedSpaceClient({ apiUrl: 'https://api.creed.space' });
      const preview = await client.getExportPreview({
        personaId: 'ambassador',
        personaName: 'Ambassador',
        includeSystemPrompt: true,
        includeConstitutions: true,
        includeUvc: false,
        selectedConstitutionIds: ['uef', 'diplomatic'],
      });

      expect(preview).toBe('# Exported Preview');
      const [, firstInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(String(firstInit.body))).toMatchObject({
        persona_id: 'ambassador',
        constitution_ids: ['uef', 'diplomatic'],
        include_system_prompt: true,
        include_constitutions: true,
        include_uvc: false,
      });

      // Second POST must NOT be served from GET cache or carry If-None-Match
      await client.getExportPreview({
        personaId: 'ambassador',
        personaName: 'Ambassador',
        includeSystemPrompt: false,
        includeConstitutions: false,
        includeUvc: false,
        selectedConstitutionIds: ['uef'],
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [, secondInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
      const secondHeaders = secondInit.headers as Record<string, string>;
      expect(secondHeaders['If-None-Match']).toBeUndefined();
      expect(JSON.parse(String(secondInit.body)).constitution_ids).toEqual([]);
    });
  });

  describe('Server tool handlers & schema parity', () => {
    it('routes adjudicate to https://api.creed.space by default, prevents no-hash spoofing, and forwards full handshake party fields', async () => {
      const fetchMock = jest.fn(async (url: unknown) => {
        const u = String(url);
        if (u.endsWith('/api/v1/pdp/adjudicate')) {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ decision: 'allow', hash: 'k1' }),
          } as unknown as Response;
        }
        if (u.endsWith('/api/safety/multi-scale/handshake')) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({ rationale: 'synthesized' }),
          } as unknown as Response;
        }
        if (u.includes('/api/v1/uvc/')) {
          return {
            ok: false,
            status: 404,
            statusText: 'Not Found',
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({}),
          } as unknown as Response;
        }
        return {
          ok: false,
          status: 503,
          statusText: 'Unavailable',
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({}),
        } as unknown as Response;
      });
      global.fetch = mockUpstreamFetch(
        fetchMock as unknown as (input: FetchInput, init?: FetchInit) => Promise<Response>
      );

      const port = nextAuditPort++;
      mcpServer = new CreedSpaceMCPServer({
        transport: 'http',
        http: { port, host: '127.0.0.1', cors: false, stateless: true },
      });
      await mcpServer.start();

      // 1. adjudicate hits default https://api.creed.space/api/v1/pdp/adjudicate
      const adjRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'adjudicate', arguments: { question: 'Is this safe?' } },
        }),
      });
      expect(adjRes.status).toBe(200);
      expect(
        fetchMock.mock.calls.some(
          ([u]) => String(u) === 'https://api.creed.space/api/v1/pdp/adjudicate'
        )
      ).toBe(true);

      // 2. attest_response must NOT pass literal "no-hash" when creedHash is null
      const freshPort = nextAuditPort++;
      const freshServer = new CreedSpaceMCPServer({
        transport: 'http',
        http: { port: freshPort, host: '127.0.0.1', cors: false, stateless: true },
      });
      // Force getMergedConstitution to fail so creedHash stays null
      global.fetch = mockUpstreamFetch(
        async () =>
          ({
            ok: false,
            status: 404,
            statusText: 'Not Found',
            headers: new Headers({ 'content-type': 'application/json' }),
            json: async () => ({}),
          }) as unknown as Response
      );

      await freshServer.start();
      try {
        const attestRes = await fetch(`http://127.0.0.1:${freshPort}/mcp`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'attest_response',
              arguments: { response: 'Spoofed attestation with literal no-hash token' },
            },
          }),
        });
        const attestBody = (await attestRes.json()) as {
          result: { structuredContent: { attestationPresent: boolean; status: string } };
        };
        expect(attestBody.result.structuredContent.attestationPresent).toBe(false);
        expect(attestBody.result.structuredContent.status).toBe('warn');
      } finally {
        await freshServer.stop();
      }

      // 3. perform_multi_scale_handshake preserves persona_id, agency, constraints, and capabilities
      global.fetch = mockUpstreamFetch(
        fetchMock as unknown as (input: FetchInput, init?: FetchInit) => Promise<Response>
      );
      const hsRes = await fetch(`http://127.0.0.1:${port}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'perform_multi_scale_handshake',
            arguments: {
              parties: [
                {
                  entity_id: 'agent-a',
                  scale: 'micro',
                  persona_id: 'mediator',
                  agency: 0.75,
                  constraints: 0.4,
                  capabilities: ['negotiate'],
                },
              ],
              invariants: ['human_safety'],
            },
          },
        }),
      });
      expect(hsRes.status).toBe(200);
      const hsCall = fetchMock.mock.calls.find(([u]) =>
        String(u).endsWith('/api/safety/multi-scale/handshake')
      ) as unknown as [string, RequestInit];
      expect(JSON.parse(String(hsCall[1].body))).toEqual({
        parties: [
          {
            entity_id: 'agent-a',
            scale: 'micro',
            persona_id: 'mediator',
            agency: 0.75,
            constraints: 0.4,
            capabilities: ['negotiate'],
          },
        ],
        invariants: ['human_safety'],
      });
    });

    it('keeps package.json, server.json, and MCP_SERVER_VERSION synchronized', () => {
      const pkg = JSON.parse(readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
      const srv = JSON.parse(readFileSync(path.resolve(__dirname, '../server.json'), 'utf8'));

      expect(pkg.version).toBe(MCP_SERVER_VERSION);
      expect(srv.version).toBe(MCP_SERVER_VERSION);
      expect(srv.packages[0].version).toBe(MCP_SERVER_VERSION);
      expect(srv.packages[0].identifier).toBe(pkg.name);
      expect(srv.name).toBe(pkg.mcpName);
    });
  });
});
