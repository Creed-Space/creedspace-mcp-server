import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { CreedSpaceClient } from './api-client.js';
import { CREEDSPACE_TOOLS } from './tools.js';
import { CreedSpaceConfig, TransportType, HttpConfig } from './types.js';
import { startHttpTransport, type HttpTransportHandle } from './transports/index.js';
import { MCP_SERVER_VERSION } from './version.js';
import {
  validateToolArgs,
  GetConstitutionSchema,
  GetSystemPromptSchema,
  SetPersonaSchema,
  GetUvcQualitiesSchema,
  GetAnchorSchema,
  AttestResponseSchema,
  PreviewExportSchema,
  GetConstitutionByIdSchema,
  SearchConstitutionsSchema,
  AdjudicateSchema,
  HeartbeatSchema,
  MultiScaleHandshakeSchema,
  GetScaleAttestationSchema,
} from './validation.js';

function parsePositiveTimeout(raw: string | undefined, fallbackMs: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackMs;
}

const PDP_REQUEST_TIMEOUT_MS = parsePositiveTimeout(process.env.CREEDSPACE_PDP_TIMEOUT_MS, 10000);

function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(PDP_REQUEST_TIMEOUT_MS);
}

/**
 * Build a tool result whose text content is the pretty-printed serialization of
 * the structured payload. Every tool declares an outputSchema, and the MCP spec
 * requires a conforming `structuredContent` alongside the text fallback.
 */
function jsonResult(structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
  };
}

/**
 * Build a tool result whose text content is human-readable prose, paired with a
 * structured payload carrying the same information in machine-readable form.
 */
function textResult(text: string, structuredContent: Record<string, unknown>) {
  return {
    content: [{ type: 'text' as const, text }],
    structuredContent,
  };
}

/**
 * Normalize an opaque upstream API response into a structured-content object.
 * The passthrough endpoints are declared `additionalProperties: true`, so a
 * non-object payload is wrapped rather than dropped.
 */
function passthroughResult(payload: unknown) {
  const structured =
    payload !== null && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : { result: payload };
  return jsonResult(structured);
}

export class CreedSpaceMCPServer {
  private server: Server;
  private client: CreedSpaceClient;
  private currentPersona: string;
  private activeConstitutions: string[];
  private baseUrl: string;
  private transportType: TransportType;
  private httpConfig: HttpConfig;
  private httpHandle?: HttpTransportHandle;

  constructor(config: Partial<CreedSpaceConfig> = {}) {
    this.currentPersona = config.persona ?? 'ambassador';
    this.activeConstitutions = ['UEF']; // Default constitutions
    const rawBaseUrl =
      config.baseUrl ??
      config.apiUrl ??
      process.env.CREEDSPACE_API_URL ??
      'https://api.creed.space';
    this.baseUrl = rawBaseUrl.replace(/\/+$/, '');
    this.client = new CreedSpaceClient(config);
    this.transportType = config.transport ?? 'stdio';
    this.httpConfig = config.http ?? {
      port: 3100,
      host: 'localhost',
      // Secure-by-default: CORS disabled unless explicitly enabled. Without an
      // apiKey there is no auth middleware, so a permissive CORS default would
      // let any browser origin reaching localhost dispatch MCP tool calls.
      cors: false,
    };

    this.server = this.createMcpServer();
  }

  private createMcpServer(): Server {
    const mcpServer = new Server(
      {
        name: 'creedspace',
        version: MCP_SERVER_VERSION,
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.setupHandlers(mcpServer);
    return mcpServer;
  }

  private setupHandlers(targetServer: Server): void {
    // List available tools
    targetServer.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: CREEDSPACE_TOOLS,
    }));

    // Handle tool calls
    targetServer.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name, arguments: rawArgs } = request.params;

      try {
        switch (name) {
          case 'get_constitution': {
            const args = validateToolArgs(GetConstitutionSchema, {
              personaId: rawArgs?.persona_id ?? this.currentPersona,
            });
            const personaId = args.personaId;
            const constitution = await this.client.getMergedConstitution(personaId);
            const creedAttestation = this.client.getCreedAttestation();
            return jsonResult({
              persona: constitution.persona.name,
              icon: constitution.persona.icon,
              totalRules: constitution.totalRules,
              content: constitution.mergedContent,
              uvcToken: constitution.uvcToken,
              creedAttestation,
            });
          }

          case 'list_personas': {
            const personas = await this.client.getPersonas();
            return jsonResult({
              current: this.currentPersona,
              available: personas.map((p) => ({
                id: p.id,
                name: p.name,
                icon: p.icon,
                description: p.description,
                active: p.isActive,
              })),
            });
          }

          case 'set_persona': {
            const args = validateToolArgs(SetPersonaSchema, {
              personaId: rawArgs?.persona_id,
            });
            const personaId = args.personaId;

            // Verify persona exists
            const persona = await this.client.getPersona(personaId);
            this.currentPersona = personaId;
            this.client.setPersona(personaId);

            const message = `Switched to ${persona.name} persona (${persona.icon}). ${persona.description}`;
            return textResult(message, {
              id: persona.id ?? personaId,
              name: persona.name,
              icon: persona.icon,
              description: persona.description,
              message,
            });
          }

          case 'get_uvc_qualities': {
            const args = validateToolArgs(GetUvcQualitiesSchema, {
              personaId: rawArgs?.persona_id ?? this.currentPersona,
            });
            const personaId = args.personaId;
            const uvc = await this.client.getUvcQualities(personaId);

            if (!uvc) {
              return textResult(`No UVC qualities configured for ${personaId}`, {
                personaId,
                configured: false,
                qualities: null,
              });
            }

            return jsonResult({
              personaId,
              configured: true,
              qualities: uvc.qualities ?? null,
            });
          }

          case 'get_system_prompt': {
            const args = validateToolArgs(GetSystemPromptSchema, {
              personaId: rawArgs?.persona_id ?? this.currentPersona,
            });
            const systemPrompt = await this.client.getSystemPrompt(args.personaId);
            const creedAttestation = this.client.getCreedAttestation();

            return textResult(`${systemPrompt}\n\n${creedAttestation}`, {
              personaId: args.personaId,
              systemPrompt,
              creedAttestation,
            });
          }

          case 'preview_export': {
            const args = validateToolArgs(PreviewExportSchema, {
              personaId: rawArgs?.persona_id ?? this.currentPersona,
              includeSystemPrompt: rawArgs?.include_system_prompt,
              includeConstitutions: rawArgs?.include_constitutions,
              includeUvc: rawArgs?.include_uvc,
            });

            const config = {
              personaId: args.personaId,
              personaName: '',
              includeSystemPrompt: args.includeSystemPrompt,
              includeConstitutions: args.includeConstitutions,
              includeUvc: args.includeUvc,
              selectedConstitutionIds: [] as string[],
            };

            // Get persona name
            const persona = await this.client.getPersona(config.personaId);
            config.personaName = persona.name;

            // Get all constitution IDs for this persona
            const constitutions = await this.client.getConstitutions(config.personaId);
            config.selectedConstitutionIds = constitutions.map((c) => c.id);

            const preview = await this.client.getExportPreview(config);

            return textResult(preview, {
              personaId: config.personaId,
              personaName: config.personaName,
              preview,
              includeSystemPrompt: config.includeSystemPrompt,
              includeConstitutions: config.includeConstitutions,
              includeUvc: config.includeUvc,
              constitutionIds: config.selectedConstitutionIds,
            });
          }

          case 'get_constitution_by_id': {
            const args = validateToolArgs(GetConstitutionByIdSchema, {
              constitutionId: rawArgs?.constitution_id,
            });

            const constitutions = await this.client.getConstitutions();
            const constitution = constitutions.find((c) => c.id === args.constitutionId);

            if (!constitution) {
              throw new Error(`Constitution not found: ${args.constitutionId}`);
            }

            return jsonResult({ ...constitution });
          }

          case 'search_constitutions': {
            const args = validateToolArgs(SearchConstitutionsSchema, {
              query: rawArgs?.query,
              personaId: rawArgs?.persona_id,
            });

            let constitutions = await this.client.getConstitutions(args.personaId);

            if (args.query) {
              const searchLower = args.query.toLowerCase();
              constitutions = constitutions.filter(
                (c) =>
                  c.name.toLowerCase().includes(searchLower) ||
                  c.content.toLowerCase().includes(searchLower)
              );
            }

            return jsonResult({
              query: args.query,
              persona: args.personaId ?? 'all',
              results: constitutions.length,
              constitutions: constitutions.map((c) => ({
                id: c.id,
                name: c.name,
                persona: c.personaId,
                isSystem: c.isSystemConstitution,
                preview: c.content.substring(0, 200) + '...',
              })),
            });
          }

          case 'get_active_persona': {
            const persona = await this.client.getPersona(this.currentPersona);
            return jsonResult({
              id: persona.id ?? this.currentPersona,
              name: persona.name,
              icon: persona.icon,
              description: persona.description,
            });
          }

          case 'clear_cache': {
            this.client.clearCache();
            const message =
              'Cache cleared successfully. Fresh data will be fetched on next request.';
            return textResult(message, { cleared: true, message });
          }

          case 'adjudicate': {
            const rawContext = rawArgs?.context as Record<string, unknown> | undefined;
            const args = validateToolArgs(AdjudicateSchema, {
              question: rawArgs?.question,
              personaId: rawArgs?.persona_id ?? this.currentPersona,
              context: rawContext
                ? {
                    constitutions: rawContext.constitutions,
                    adherenceLevel: rawContext.adherence_level,
                    influenceScope: rawContext.influence_scope,
                    userId: rawContext.user_id,
                    sessionId: rawContext.session_id,
                  }
                : undefined,
            });

            // Call PDP adjudicate API
            const response = await fetch(`${this.baseUrl}/api/v1/pdp/adjudicate`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(this.client.getApiKey() ? { 'X-API-Key': this.client.getApiKey() } : {}),
              },
              signal: timeoutSignal(),
              body: JSON.stringify({
                message: args.question,
                persona: args.personaId,
                constitutions: args.context?.constitutions ?? this.activeConstitutions,
                adherence_level: args.context?.adherenceLevel ?? 3,
                influence_scope: args.context?.influenceScope ?? 'advise_only',
                context: {
                  user_id: args.context?.userId,
                  session_id: args.context?.sessionId,
                },
              }),
            });

            if (!response.ok) {
              throw new Error(`PDP adjudicate failed: ${response.status} ${response.statusText}`);
            }

            const kernel = await response.json();

            // Return the decision kernel as tool result
            return passthroughResult(kernel);
          }

          case 'get_anchor': {
            const args = validateToolArgs(GetAnchorSchema, {
              personaId: rawArgs?.persona_id ?? this.currentPersona,
              maxLength: rawArgs?.max_length ?? 1500,
            });

            const constitution = await this.client.getMergedConstitution(args.personaId);
            const creedAttestation = this.client.getCreedAttestation();

            // Extract top 10 non-negotiable rules
            const rules = constitution.mergedContent
              .split('\n')
              .filter((line) => line.trim() && !line.startsWith('#'))
              .slice(0, 10);

            // Build compact anchor
            const anchor = [
              `## Creed Anchor - ${constitution.persona.name}`,
              creedAttestation,
              '',
              '### Core Rules (Non-Negotiable):',
              ...rules.map((r, i) => `${i + 1}. ${r.trim()}`),
              '',
              `UVC: ${constitution.uvcToken || 'Not configured'}`,
              `Total Rules: ${constitution.totalRules}`,
            ].join('\n');

            // Truncate if needed
            const maxLen = args.maxLength ?? 1500;
            const truncated = anchor.length > maxLen;
            const truncatedAnchor = truncated ? anchor.substring(0, maxLen - 3) + '...' : anchor;

            return textResult(truncatedAnchor, {
              personaId: args.personaId,
              persona: constitution.persona.name,
              anchor: truncatedAnchor,
              truncated,
              maxLength: maxLen,
              totalRules: constitution.totalRules,
            });
          }

          case 'attest_response': {
            const args = validateToolArgs(AttestResponseSchema, {
              response: rawArgs?.response,
              personaId: rawArgs?.persona_id ?? this.currentPersona,
            });

            // Resolve active creed hash (fetching persona constitution lazily when unset)
            let currentHash = this.client.getCreedHash();
            if (!currentHash && typeof this.client.getMergedConstitution === 'function') {
              const merged = await this.client
                .getMergedConstitution(args.personaId)
                .catch(() => null);
              currentHash = merged?.creedHash ?? this.client.getCreedHash() ?? null;
            }

            // Simple pattern checks against constitution rules
            const violations: string[] = [];
            const warnings: string[] = [];

            // Check for obvious rule violations (simplified)
            const responseText = args.response.toLowerCase();

            // Check against never qualities if available
            const uvc = await this.client.getUvcQualities(args.personaId).catch(() => null);
            if (uvc?.qualities?.never) {
              for (const neverQuality of uvc.qualities.never) {
                if (responseText.includes(neverQuality.toLowerCase())) {
                  violations.push(`Contains forbidden quality: ${neverQuality}`);
                }
              }
            }

            // Check for creed hash in response; never match a fallback placeholder when null
            const hasAttestation = Boolean(
              currentHash && currentHash.length > 0 && args.response.includes(currentHash)
            );
            if (!hasAttestation) {
              warnings.push('Response lacks creed attestation');
            }

            const result = {
              status: violations.length > 0 ? 'fail' : warnings.length > 0 ? 'warn' : 'pass',
              creedHash: currentHash,
              violations,
              warnings,
              attestationPresent: hasAttestation,
            };

            return jsonResult(result);
          }

          case 'heartbeat': {
            const args = validateToolArgs(HeartbeatSchema, {
              messageCount: rawArgs?.message_count,
              personaId: rawArgs?.persona_id ?? this.currentPersona,
              force: rawArgs?.force,
            });

            // Return anchor every 10 messages or when forced
            if (args.force || (args.messageCount > 0 && args.messageCount % 10 === 0)) {
              const constitution = await this.client.getMergedConstitution(args.personaId);
              const creedAttestation = this.client.getCreedAttestation();

              // Extract key rules for re-anchoring
              const rules = constitution.mergedContent
                .split('\n')
                .filter((line) => line.trim() && !line.startsWith('#'))
                .slice(0, 5); // Top 5 rules for heartbeat

              const miniAnchor = [
                `[Context Refresh - Message ${args.messageCount}]`,
                creedAttestation,
                'Key Rules:',
                ...rules.map((r, i) => `${i + 1}. ${r.trim().substring(0, 100)}`),
                `Persona: ${constitution.persona.name}`,
              ].join('\n');

              return textResult(miniAnchor, {
                anchored: true,
                messageCount: args.messageCount,
                personaId: args.personaId,
                text: miniAnchor,
                persona: constitution.persona.name,
              });
            } else {
              // No anchor needed yet
              const ack = `[Heartbeat OK - Message ${args.messageCount}]`;
              return textResult(ack, {
                anchored: false,
                messageCount: args.messageCount,
                personaId: args.personaId,
                text: ack,
              });
            }
          }

          case 'perform_multi_scale_handshake': {
            const args = validateToolArgs(MultiScaleHandshakeSchema, {
              parties: Array.isArray(rawArgs?.parties)
                ? rawArgs.parties.map((party) => {
                    const p = (party ?? {}) as Record<string, unknown>;
                    return {
                      entityId: p.entity_id,
                      scale: p.scale,
                      personaId: p.persona_id,
                      agency: p.agency,
                      constraints: p.constraints,
                      capabilities: p.capabilities,
                    };
                  })
                : rawArgs?.parties,
              invariants: rawArgs?.invariants,
            });

            // Call the multi-scale handshake API endpoint
            const response = await this.client.performMultiScaleHandshake(
              args.parties.map((p) => ({
                entity_id: p.entityId,
                scale: p.scale,
                ...(p.personaId !== undefined ? { persona_id: p.personaId } : {}),
                ...(p.agency !== undefined ? { agency: p.agency } : {}),
                ...(p.constraints !== undefined ? { constraints: p.constraints } : {}),
                ...(p.capabilities !== undefined ? { capabilities: p.capabilities } : {}),
              })),
              args.invariants
            );

            return passthroughResult(response);
          }

          case 'get_scale_attestation': {
            const args = validateToolArgs(GetScaleAttestationSchema, {
              entityId: rawArgs?.entity_id,
              scale: rawArgs?.scale,
              includeChain: rawArgs?.include_chain,
            });

            // Call the attestation API endpoint
            const attestation = await this.client.getScaleAttestation(
              args.entityId,
              args.scale,
              args.includeChain
            );

            return passthroughResult(attestation);
          }

          default:
            throw new Error(`Unknown tool: ${name}`);
        }
      } catch (error) {
        // SECURITY: Log error metadata without raw tool arguments; tool args can
        // contain prompts, user IDs, session IDs, or secrets.
        const errorContext = {
          toolName: name,
          argsRedacted: true,
          persona: this.currentPersona,
          timestamp: new Date().toISOString(),
          stack: error instanceof Error ? error.stack : undefined,
        };

        console.error('[MCP_SERVER_ERROR]', JSON.stringify(errorContext));

        // Re-throw with proper error chain to preserve original context
        if (error instanceof Error) {
          const enhancedError = new Error(`MCP tool '${name}' failed: ${error.message}`);
          enhancedError.cause = error; // Preserve error chain
          throw enhancedError;
        }

        // For non-Error objects, create specific actionable error
        throw new Error(`MCP tool '${name}' failed with unknown error type: ${String(error)}`);
      }
    });
  }

  async start(): Promise<void> {
    if (this.transportType === 'http') {
      // HTTP transport mode
      this.httpHandle = await startHttpTransport(this.server, {
        port: this.httpConfig.port,
        host: this.httpConfig.host,
        corsEnabled: this.httpConfig.cors,
        corsOrigins: this.httpConfig.corsOrigins,
        enableJsonResponse: this.httpConfig.enableJsonResponse ?? true,
        apiKey: this.client.getApiKey(),
        stateless: this.httpConfig.stateless,
        createServer: () => this.createMcpServer(),
      });

      console.error('Creed Space MCP Server started (HTTP transport)');
      console.error(`Active persona: ${this.currentPersona}`);
      console.error(`Listening on: http://${this.httpConfig.host}:${this.httpConfig.port}/mcp`);
    } else {
      // Default stdio transport mode
      const transport = new StdioServerTransport();
      await this.server.connect(transport);

      // Log to stderr so it doesn't interfere with stdio protocol
      console.error('Creed Space MCP Server started (stdio transport)');
      console.error(`Active persona: ${this.currentPersona}`);
    }
  }

  async stop(): Promise<void> {
    if (this.httpHandle) {
      await this.httpHandle.close();
      this.httpHandle = undefined;
    }
    await this.server.close();
    console.error('Creed Space MCP Server stopped');
  }

  getServer(): Server {
    return this.server;
  }
}
