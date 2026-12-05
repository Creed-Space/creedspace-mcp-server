import { CreedSpaceMCPServer } from '../src/server';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { MCP_SERVER_VERSION } from '../src/version';
import { CreedSpaceClient } from '../src/api-client';

// Mock dependencies
jest.mock('@modelcontextprotocol/sdk/server/index.js');
jest.mock('@modelcontextprotocol/sdk/server/stdio.js');
jest.mock('../src/api-client');
jest.mock('../src/transports/index');

describe('CreedSpaceMCPServer', () => {
  let server: CreedSpaceMCPServer;
  let mockServerInstance: any;
  let consoleErrorSpy: jest.SpiedFunction<typeof console.error>;

  beforeEach(() => {
    // Reset mocks
    jest.clearAllMocks();
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    // Setup server mock
    mockServerInstance = {
      setRequestHandler: jest.fn(),
      connect: jest.fn(),
      close: jest.fn(),
    };
    (Server as unknown as jest.Mock).mockImplementation(() => mockServerInstance);

    server = new CreedSpaceMCPServer();
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe('Initialization', () => {
    it.each([
      {
        config: {},
        env: undefined,
        api: 'https://api.creed.space',
        pdp: 'https://api.creed.space',
      },
      {
        config: {},
        env: 'https://env.invalid',
        api: 'https://env.invalid',
        pdp: 'https://env.invalid',
      },
      {
        config: { apiUrl: 'https://explicit.invalid' },
        env: 'https://env.invalid',
        api: 'https://explicit.invalid',
        pdp: 'https://explicit.invalid',
      },
      {
        config: { apiUrl: 'https://explicit.invalid', baseUrl: 'http://127.0.0.1:8000' },
        env: undefined,
        api: 'https://explicit.invalid',
        pdp: 'http://127.0.0.1:8000',
      },
    ])('resolves API and explicit adjudication origins: %j', (row) => {
      const previous = process.env.CREEDSPACE_API_URL;
      try {
        if (row.env === undefined) delete process.env.CREEDSPACE_API_URL;
        else process.env.CREEDSPACE_API_URL = row.env;
        const configured = new CreedSpaceMCPServer(row.config);
        expect((configured as any).baseUrl).toBe(row.pdp);
        expect(CreedSpaceClient).toHaveBeenLastCalledWith(
          expect.objectContaining({ apiUrl: row.api })
        );
      } finally {
        if (previous === undefined) delete process.env.CREEDSPACE_API_URL;
        else process.env.CREEDSPACE_API_URL = previous;
      }
    });

    it('should create SDK server instance', () => {
      expect(Server).toHaveBeenCalledWith(
        { name: 'creedspace', version: MCP_SERVER_VERSION },
        { capabilities: { tools: {} } }
      );
    });

    it('should register request handlers', () => {
      expect(mockServerInstance.setRequestHandler).toHaveBeenCalledWith(
        ListToolsRequestSchema,
        expect.any(Function)
      );
      expect(mockServerInstance.setRequestHandler).toHaveBeenCalledWith(
        CallToolRequestSchema,
        expect.any(Function)
      );
    });

    it('should start stdio transport by default', async () => {
      await server.start();
      expect(mockServerInstance.connect).toHaveBeenCalled();
      expect(consoleErrorSpy).toHaveBeenNthCalledWith(
        1,
        'Creed Space MCP Server started (stdio transport)'
      );
      expect(consoleErrorSpy).toHaveBeenNthCalledWith(2, 'Active persona: ambassador');
    });
  });

  describe('Tool Handling', () => {
    let callToolHandler: (request: any) => Promise<any>;

    beforeEach(() => {
      // Extract the registered handler
      const calls = mockServerInstance.setRequestHandler.mock.calls;
      const callToolArgs = calls.find((args: any) => args[0] === CallToolRequestSchema);
      callToolHandler = callToolArgs[1];
    });

    it.each([
      {
        adherence_level: 5,
        influence_scope: 'compare_options',
        user_id: 'dummy-user',
        session_id: 'dummy-session',
      },
      {
        adherenceLevel: 5,
        influenceScope: 'compare_options',
        userId: 'dummy-user',
        sessionId: 'dummy-session',
      },
    ])('preserves wire and camelCase adjudication context: %j', async (context) => {
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({ decision: 'dummy' }),
      } as Response);
      try {
        await callToolHandler({
          params: { name: 'adjudicate', arguments: { question: 'A dummy question', context } },
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        const body = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body));
        expect(body).toMatchObject({
          adherence_level: 5,
          influence_scope: 'compare_options',
          context: { user_id: 'dummy-user', session_id: 'dummy-session' },
        });
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it.each([
      { adherence_level: 5, adherenceLevel: 1 },
      { adherence_level: null },
      { adherence_level: [] },
    ])('rejects conflicting or malformed adjudication aliases before fetch: %j', async (context) => {
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockRejectedValue(new Error('Unexpected fetch in validation rejection test'));
      try {
        await expect(
          callToolHandler({
            params: { name: 'adjudicate', arguments: { question: 'A dummy question', context } },
          })
        ).rejects.toThrow();
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('requests only the read-only backend persona preview', async () => {
      const client = (CreedSpaceClient as jest.Mock).mock.instances[0];
      client.getExportPreview.mockResolvedValue('{"persona":"sentinel"}');
      const result = await callToolHandler({ params: {
        name: 'preview_export', arguments: { persona_id: 'sentinel' },
      } });
      expect(result.content[0].text).toBe('{"persona":"sentinel"}');
      expect(client.getExportPreview).toHaveBeenCalledWith(expect.objectContaining({ personaId: 'sentinel' }));
      expect(client.getExportPreview.mock.calls[0][0]).not.toHaveProperty('selectedConstitutionIds');
      expect(client.getPersona).not.toHaveBeenCalled();
      expect(client.getConstitutions).not.toHaveBeenCalled();
    });

    it.each([
      { include_system_prompt: false }, { include_constitutions: false }, { include_uvc: false },
      { includeSystemPrompt: false }, { includeUvc: null }, { include_uvc: 'true' },
      { include_uvc: true, includeUvc: false }, { persona_id: 'sentinel', personaId: 'ambassador' },
      { selectedConstitutionIds: [] }, { selected_constitution_ids: ['private'] },
      { constitutionIds: [] }, { constitution_ids: ['private'] }, { format: 'json' },
      { include_metadata: false }, { include_personas: false }, { adherence_level: 'strict' },
    ])('rejects unsupported raw preview arguments %p before any client request', async (args) => {
      const client = (CreedSpaceClient as jest.Mock).mock.instances[0];
      await expect(callToolHandler({ params: { name: 'preview_export', arguments: args } }))
        .rejects.toThrow();
      expect(client.getExportPreview).not.toHaveBeenCalled();
      expect(client.getPersona).not.toHaveBeenCalled();
      expect(client.getConstitutions).not.toHaveBeenCalled();
    });

    it('should handle unknown tools gracefully', async () => {
      const request = {
        params: {
          name: 'unknown_tool',
          arguments: {},
        },
      };

      await expect(callToolHandler(request)).rejects.toThrow('Unknown tool: unknown_tool');
      expect(consoleErrorSpy).toHaveBeenCalledWith('[MCP_SERVER_ERROR]', expect.any(String));

      const [, errorPayload] = consoleErrorSpy.mock.calls.at(-1) ?? [];
      expect(JSON.parse(String(errorPayload))).toMatchObject({
        toolName: 'unknown_tool',
        argsRedacted: true,
        persona: 'ambassador',
      });
    });

    it('should include error context in unknown tool errors', async () => {
      const request = {
        params: {
          name: 'unknown_tool_with_context',
          arguments: { foo: 'bar' },
        },
      };

      try {
        await callToolHandler(request);
        fail('Should have thrown');
      } catch (error: any) {
        expect(error.message).toContain('Unknown tool');
        expect(consoleErrorSpy).toHaveBeenCalledWith('[MCP_SERVER_ERROR]', expect.any(String));

        const [, errorPayload] = consoleErrorSpy.mock.calls.at(-1) ?? [];
        const parsed = JSON.parse(String(errorPayload));
        expect(parsed).toMatchObject({
          toolName: 'unknown_tool_with_context',
          argsRedacted: true,
          persona: 'ambassador',
        });
        expect(String(errorPayload)).not.toContain('bar');
      }
    });

    it('maps the documented persona_id field when switching personas', async () => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.getPersona.mockResolvedValue({
        id: 'mediator',
        name: 'The Mediator',
        icon: 'fa-scale-balanced',
        description: 'Fair resolution',
        isActive: true,
      });

      await callToolHandler({
        params: { name: 'set_persona', arguments: { persona_id: 'mediator' } },
      });

      expect(client.getPersona).toHaveBeenCalledWith('mediator');
      expect(client.setPersona).toHaveBeenCalledWith('mediator');
    });

    it('loads the requested creed before attesting and rejects missing UVC as a warning', async () => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.getMergedConstitution.mockResolvedValue({ creedHash: 'a'.repeat(64) } as never);
      client.getCreedHash.mockReturnValue('unrelated-export-hash');
      client.getUvcQualities.mockResolvedValue(null);

      const result = await callToolHandler({
        params: {
          name: 'attest_response',
          arguments: { response: `Creed ${'a'.repeat(64)}`, persona_id: 'sentinel' },
        },
      });
      const payload = JSON.parse(result.content[0].text);

      expect(client.getMergedConstitution).toHaveBeenCalledWith('sentinel');
      expect(payload.status).toBe('warn');
      expect(payload.attestationPresent).toBe(true);
      expect(payload.creedHash).toBe('a'.repeat(64));
      expect(client.getCreedHash).not.toHaveBeenCalled();
      expect(payload.warnings).toContain('No UVC forbidden qualities configured for this persona');
    });

    it('fails attestation when UVC verification errors', async () => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.getMergedConstitution.mockResolvedValue({ creedHash: 'b'.repeat(64) } as never);
      client.getUvcQualities.mockRejectedValue(new Error('UVC unavailable'));

      await expect(
        callToolHandler({
          params: {
            name: 'attest_response',
            arguments: { response: 'response', persona_id: 'sentinel' },
          },
        })
      ).rejects.toThrow('UVC unavailable');
    });

    it('rejects attestation when this request has no verified creed hash', async () => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.getMergedConstitution.mockResolvedValue({} as never);
      client.getCreedHash.mockReturnValue('unrelated-export-hash');

      await expect(callToolHandler({
        params: {
          name: 'attest_response',
          arguments: { response: 'response', persona_id: 'sentinel' },
        },
      })).rejects.toThrow('Cannot attest response without a verified creed hash');
      expect(client.getCreedHash).not.toHaveBeenCalled();
      expect(client.getUvcQualities).not.toHaveBeenCalled();
    });

    it.each([
      ['get_constitution', { persona_id: 'sentinel' }],
      ['get_anchor', { persona_id: 'sentinel', max_length: 1500 }],
      ['heartbeat', { persona_id: 'sentinel', message_count: 10 }],
    ])('binds %s output to its returned constitution hash', async (name, args) => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.getMergedConstitution.mockResolvedValue({
        persona: { id: 'sentinel', name: 'Sentinel', icon: 'shield' },
        mergedContent: 'Respect privacy.', totalRules: 1, creedHash: 'a'.repeat(64),
      } as never);
      client.getCreedAttestation.mockReturnValue('unrelated-export-attestation');

      const result = await callToolHandler({ params: { name, arguments: args } });

      expect(result.content[0].text).toContain('a'.repeat(64));
      expect(result.content[0].text).not.toContain('unrelated-export-attestation');
      expect(client.getCreedAttestation).not.toHaveBeenCalled();
    });

    it('returns the request-local system prompt without appending instance state', async () => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.getSystemPrompt.mockResolvedValue('Request-local creed and rules');
      client.getCreedAttestation.mockReturnValue('unrelated-export-attestation');

      const result = await callToolHandler({
        params: { name: 'get_system_prompt', arguments: { persona_id: 'sentinel' } },
      });

      expect(result.content[0].text).toBe('Request-local creed and rules');
      expect(client.getCreedAttestation).not.toHaveBeenCalled();
    });

    it('translates multi-scale tool fields to the backend contract', async () => {
      const client = (CreedSpaceClient as jest.MockedClass<typeof CreedSpaceClient>).mock
        .instances[0] as jest.Mocked<CreedSpaceClient>;
      client.performMultiScaleHandshake.mockResolvedValue({ status: 'ok' });

      await callToolHandler({
        params: {
          name: 'perform_multi_scale_handshake',
          arguments: {
            parties: [
              {
                entity_id: 'agent-1',
                scale: 'micro',
                persona_id: 'sentinel',
                adherence: 4,
                scopes: ['P'],
                agency: 0.8,
                constraints: 0.2,
                perspective: 'user',
              },
            ],
            invariants: ['protect privacy'],
          },
        },
      });

      expect(client.performMultiScaleHandshake).toHaveBeenCalledWith(
        [
          expect.objectContaining({
            party_id: 'agent-1',
            persona_id: 'sentinel',
            adherence: 4,
            scopes: ['P'],
          }),
        ],
        ['protect privacy']
      );
    });
  });
});
