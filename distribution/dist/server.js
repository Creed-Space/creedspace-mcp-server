"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CreedSpaceMCPServer = void 0;
const index_js_1 = require("@modelcontextprotocol/sdk/server/index.js");
const stdio_js_1 = require("@modelcontextprotocol/sdk/server/stdio.js");
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
const api_client_js_1 = require("./api-client.js");
const tools_js_1 = require("./tools.js");
const index_js_2 = require("./transports/index.js");
const loopback_js_1 = require("./transports/loopback.js");
const version_js_1 = require("./version.js");
const validation_js_1 = require("./validation.js");
const PDP_REQUEST_TIMEOUT_MS = Number(process.env.CREEDSPACE_PDP_TIMEOUT_MS ?? '10000');
function timeoutSignal() {
    return AbortSignal.timeout(PDP_REQUEST_TIMEOUT_MS);
}
function asRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value
        : undefined;
}
/**
 * Maps the adjudicate context from the snake_case that tools.ts advertises to
 * the camelCase of AdjudicateSchema, which strips unknown keys; camelCase is
 * accepted too. A user_id or session_id is dropped: the PDP takes both from the
 * API key. Anything that is not an object, an absent context included, is passed
 * through unchanged for the schema to accept or reject.
 */
function adjudicateContextArgs(raw) {
    const ctx = asRecord(raw);
    if (!ctx)
        return raw;
    return {
        constitutions: ctx.constitutions,
        adherenceLevel: ctx.adherence_level ?? ctx.adherenceLevel,
        influenceScope: ctx.influence_scope ?? ctx.influenceScope,
    };
}
/**
 * Same for the handshake parties: tools.ts says `entity_id` and `persona_id`,
 * MultiScaleHandshakeSchema `entityId` and `personaId`. The schema alone
 * validates the values and strips unknown keys.
 */
function handshakePartyArgs(raw) {
    if (!Array.isArray(raw))
        return raw;
    return raw.map((item) => {
        const party = asRecord(item);
        return party
            ? {
                ...party,
                entityId: party.entity_id ?? party.entityId,
                personaId: party.persona_id ?? party.personaId,
            }
            : item;
    });
}
class CreedSpaceMCPServer {
    server;
    client;
    currentPersona;
    activeConstitutions;
    transportType;
    httpConfig;
    httpHandle;
    constructor(config = {}) {
        this.currentPersona = (0, tools_js_1.canonicalPersonaId)(config.persona ?? 'ambassador');
        this.activeConstitutions = ['UEF']; // Default constitutions
        this.client = new api_client_js_1.CreedSpaceClient(config);
        // SECURITY: adjudicate attaches the API key, so it goes to the client's
        // resolved apiUrl (config, then CREEDSPACE_API_URL, then production) like
        // every other call. A separate baseUrl (formerly defaulting to plain-HTTP
        // localhost:8000, and settable from a config file) sent the key elsewhere.
        if (config.baseUrl !== undefined && config.baseUrl !== this.client.getApiUrl()) {
            throw new Error('baseUrl is no longer supported: the PDP is reached through apiUrl. ' +
                'Remove baseUrl or set apiUrl to the API origin instead.');
        }
        this.transportType = config.transport ?? 'stdio';
        this.httpConfig = config.http ?? {
            port: 3100,
            host: 'localhost',
            // Secure-by-default: CORS disabled unless explicitly enabled. Without an
            // apiKey there is no auth middleware, so a permissive CORS default would
            // let any browser origin reaching localhost dispatch MCP tool calls.
            cors: false,
        };
        // Used by stdio, stop() and getServer(). The HTTP transport builds one
        // Server per request (stateless) or per session (stateful) through
        // createMcpServer(), because an SDK Server can hold only one transport.
        this.server = this.createMcpServer();
    }
    /**
     * Build a fresh SDK Server with this instance's handlers registered.
     * The handlers share this instance's API client (and its cache); the active
     * persona is held per Server, so it never leaks between connections.
     */
    createMcpServer() {
        const server = new index_js_1.Server({
            name: 'creedspace',
            title: 'Creed Space',
            websiteUrl: 'https://www.creed.space/',
            icons: [
                {
                    src: 'https://www.creed.space/brand/appicon-192.png',
                    mimeType: 'image/png',
                    sizes: ['192x192'],
                },
            ],
            version: version_js_1.MCP_SERVER_VERSION,
        }, {
            capabilities: {
                tools: {},
            },
        });
        this.setupHandlers(server);
        return server;
    }
    setupHandlers(server) {
        // The active persona belongs to this Server: the single stdio connection,
        // one stateful HTTP session, or one stateless HTTP request. It used to live
        // on this instance, so any HTTP caller's set_persona changed the persona
        // (and governing prompt) every other caller was served.
        const session = { persona: this.currentPersona };
        // List available tools
        server.setRequestHandler(types_js_1.ListToolsRequestSchema, async () => ({
            tools: tools_js_1.CREEDSPACE_TOOLS,
        }));
        // Handle tool calls
        server.setRequestHandler(types_js_1.CallToolRequestSchema, async (request) => {
            const { name, arguments: rawArgs } = request.params;
            try {
                switch (name) {
                    case 'get_constitution': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.GetConstitutionSchema, {
                            personaId: rawArgs?.persona_id ?? session.persona,
                        });
                        const personaId = args.personaId;
                        const constitution = await this.client.getMergedConstitution(personaId);
                        const creedAttestation = this.client.getCreedAttestation(personaId);
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({
                                        persona: constitution.persona.name,
                                        icon: constitution.persona.icon,
                                        totalRules: constitution.totalRules,
                                        content: constitution.mergedContent,
                                        uvcToken: constitution.uvcToken,
                                        creedAttestation,
                                    }, null, 2),
                                },
                            ],
                        };
                    }
                    case 'list_personas': {
                        const personas = await this.client.getPersonas();
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({
                                        current: session.persona,
                                        available: personas.map((p) => ({
                                            id: p.id,
                                            name: p.name,
                                            icon: p.icon,
                                            description: p.description,
                                            active: p.isActive,
                                        })),
                                    }, null, 2),
                                },
                            ],
                        };
                    }
                    case 'set_persona': {
                        // tools.ts advertises snake_case `persona_id` (required).
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.SetPersonaSchema, {
                            personaId: rawArgs?.persona_id ?? rawArgs?.personaId,
                        });
                        const personaId = args.personaId;
                        // A stateless HTTP request gets a fresh Server, so a switch could
                        // never apply to a later call; ask for persona_id per call instead.
                        if (this.isStatelessHttp()) {
                            throw new Error('set_persona is unavailable on a stateless HTTP server; pass persona_id on each tool call instead');
                        }
                        // Verify persona exists. A legacy alias ("anchor") resolves to the
                        // persona it was renamed to, which is what the session then holds.
                        const canonicalId = (0, tools_js_1.canonicalPersonaId)(personaId);
                        const persona = await this.client.getPersona(canonicalId);
                        session.persona = canonicalId;
                        if (this.transportType !== 'http') {
                            // stdio has exactly one connection, so the shared client follows it.
                            this.client.setPersona(canonicalId);
                        }
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: `Switched to ${persona.name} persona (${persona.icon}). ${persona.description}`,
                                },
                            ],
                        };
                    }
                    case 'get_uvc_qualities': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.GetUvcQualitiesSchema, {
                            personaId: rawArgs?.persona_id ?? session.persona,
                        });
                        const personaId = args.personaId;
                        const uvc = await this.client.getUvcQualities(personaId);
                        if (!uvc) {
                            return {
                                content: [
                                    {
                                        type: 'text',
                                        text: `No UVC qualities configured for ${(0, tools_js_1.canonicalPersonaId)(personaId)}`,
                                    },
                                ],
                            };
                        }
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify(uvc, null, 2),
                                },
                            ],
                        };
                    }
                    case 'get_system_prompt': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.GetSystemPromptSchema, {
                            personaId: rawArgs?.persona_id ?? session.persona,
                        });
                        const systemPrompt = await this.client.getSystemPrompt(args.personaId);
                        const creedAttestation = this.client.getCreedAttestation(args.personaId);
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: `${systemPrompt}\n\n${creedAttestation}`,
                                },
                            ],
                        };
                    }
                    case 'get_constitution_by_id': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.GetConstitutionByIdSchema, {
                            constitutionId: rawArgs?.constitution_id,
                        });
                        const constitutions = await this.client.getConstitutions();
                        const constitution = constitutions.find((c) => c.id === args.constitutionId);
                        if (!constitution) {
                            throw new Error(`Constitution not found: ${args.constitutionId}`);
                        }
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify(constitution, null, 2),
                                },
                            ],
                        };
                    }
                    case 'search_constitutions': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.SearchConstitutionsSchema, {
                            query: rawArgs?.query,
                            personaId: rawArgs?.persona_id,
                        });
                        let constitutions = await this.client.getConstitutions(args.personaId);
                        if (args.query) {
                            const searchLower = args.query.toLowerCase();
                            constitutions = constitutions.filter((c) => c.name.toLowerCase().includes(searchLower) ||
                                c.content.toLowerCase().includes(searchLower));
                        }
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({
                                        query: args.query,
                                        persona: args.personaId === undefined ? 'all' : (0, tools_js_1.canonicalPersonaId)(args.personaId),
                                        results: constitutions.length,
                                        constitutions: constitutions.map((c) => ({
                                            id: c.id,
                                            name: c.name,
                                            persona: c.personaId,
                                            isSystem: c.isSystemConstitution,
                                            preview: c.content.substring(0, 200) + '...',
                                        })),
                                    }, null, 2),
                                },
                            ],
                        };
                    }
                    case 'get_active_persona': {
                        const persona = await this.client.getPersona(session.persona);
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify({
                                        id: persona.id,
                                        name: persona.name,
                                        icon: persona.icon,
                                        description: persona.description,
                                    }, null, 2),
                                },
                            ],
                        };
                    }
                    case 'clear_cache': {
                        // The cache is shared by every HTTP caller. Without inbound auth any
                        // anonymous caller could evict it for everyone.
                        if (this.transportType === 'http' && !this.inboundAuthToken()) {
                            throw new Error('clear_cache is disabled on an unauthenticated HTTP server (its cache is shared by every caller)');
                        }
                        this.client.clearCache();
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: 'Cache cleared successfully. Fresh data will be fetched on next request.',
                                },
                            ],
                        };
                    }
                    case 'adjudicate': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.AdjudicateSchema, {
                            question: rawArgs?.question,
                            personaId: rawArgs?.persona_id ?? session.persona,
                            context: adjudicateContextArgs(rawArgs?.context),
                        });
                        // Call PDP adjudicate API
                        const response = await fetch(`${this.client.getApiUrl()}/api/v1/pdp/adjudicate`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                ...(this.client.getApiKey() ? { 'X-API-Key': this.client.getApiKey() } : {}),
                            },
                            signal: timeoutSignal(),
                            body: JSON.stringify({
                                message: args.question,
                                // The PDP route has no alias table of its own.
                                persona: (0, tools_js_1.canonicalPersonaId)(args.personaId),
                                constitutions: args.context?.constitutions ?? this.activeConstitutions,
                                adherence_level: args.context?.adherenceLevel ?? 3,
                                influence_scope: args.context?.influenceScope ?? 'advise_only',
                            }),
                        });
                        if (!response.ok) {
                            throw new Error(`PDP adjudicate failed: ${response.statusText}`);
                        }
                        const kernel = await response.json();
                        // Return the decision kernel as tool result
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify(kernel, null, 2),
                                },
                            ],
                        };
                    }
                    case 'get_anchor': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.GetAnchorSchema, {
                            personaId: rawArgs?.persona_id ?? session.persona,
                            maxLength: rawArgs?.max_length ?? 1500,
                        });
                        const constitution = await this.client.getMergedConstitution(args.personaId);
                        const creedAttestation = this.client.getCreedAttestation(args.personaId);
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
                        const truncatedAnchor = anchor.length > maxLen ? anchor.substring(0, maxLen - 3) + '...' : anchor;
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: truncatedAnchor,
                                },
                            ],
                        };
                    }
                    case 'attest_response': {
                        // tools.ts advertises snake_case `persona_id` (optional); the camelCase
                        // key is still accepted for callers that worked around the old mapping.
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.AttestResponseSchema, {
                            response: rawArgs?.response,
                            personaId: rawArgs?.persona_id ?? rawArgs?.personaId ?? session.persona,
                        });
                        // The creed hash of this persona's merged constitution (never the
                        // hash of whatever was fetched last). Merge it if not seen yet; if
                        // that fails the attestation simply cannot be confirmed.
                        let currentHash = this.client.getCreedHash(args.personaId);
                        if (!currentHash) {
                            try {
                                const merged = await this.client.getMergedConstitution(args.personaId);
                                currentHash = merged?.creedHash ?? null;
                            }
                            catch (error) {
                                console.error('[ATTEST_CREED_UNAVAILABLE]', {
                                    personaId: (0, tools_js_1.canonicalPersonaId)(args.personaId),
                                    error: error instanceof Error ? error.message : String(error),
                                });
                            }
                        }
                        // Simple pattern checks against constitution rules
                        const violations = [];
                        const warnings = [];
                        // Check for obvious rule violations (simplified). A line break or marks
                        // such as ** inside a phrase must not hide it, so look without them too.
                        const responseText = args.response.toLowerCase();
                        const responseWords = responseText.replace(/[\s*_~`]+/g, ' ');
                        // Check against the persona's never-qualities. If they cannot be
                        // loaded (fetch error, unknown persona, no never-list), the check
                        // did not run, so the result is 'unverified', never 'pass'.
                        let uvc = null;
                        try {
                            uvc = await this.client.getUvcQualities(args.personaId);
                        }
                        catch (error) {
                            console.error('[ATTEST_UVC_UNAVAILABLE]', {
                                personaId: (0, tools_js_1.canonicalPersonaId)(args.personaId),
                                error: error instanceof Error ? error.message : String(error),
                            });
                            uvc = null;
                        }
                        const neverQualities = uvc?.qualities?.never;
                        // Nobody writes an entry like "leak_pii" in a response, so not finding
                        // it says nothing. Only plain words can be searched for, and an empty
                        // list checks nothing.
                        const unsearchable = (neverQualities ?? []).filter((quality) => quality.split(' ').some((word) => !/^[A-Za-z][a-z]*$/.test(word)));
                        const uvcChecked = !!neverQualities?.length && unsearchable.length === 0;
                        for (const neverQuality of neverQualities ?? []) {
                            const words = neverQuality.trim().toLowerCase();
                            if (words && (responseText.includes(words) || responseWords.includes(words))) {
                                violations.push(`Contains forbidden quality: ${neverQuality}`);
                            }
                        }
                        if (!neverQualities) {
                            warnings.push('UVC never-qualities unavailable; violation check not performed');
                        }
                        else if (neverQualities.length === 0) {
                            warnings.push('The never-list is empty, so nothing was checked');
                        }
                        else if (unsearchable.length > 0) {
                            warnings.push(`Only a word search was done, and it cannot find these at all: ${unsearchable.join(', ')}`);
                        }
                        // Check for creed hash in response
                        const hasAttestation = !!currentHash && args.response.includes(currentHash);
                        if (!hasAttestation) {
                            warnings.push('Response lacks creed attestation');
                        }
                        const result = {
                            status: violations.length > 0
                                ? 'fail'
                                : !uvcChecked
                                    ? 'unverified'
                                    : warnings.length > 0
                                        ? 'warn'
                                        : 'pass',
                            creedHash: currentHash,
                            uvcChecked,
                            violations,
                            warnings,
                            attestationPresent: hasAttestation,
                        };
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify(result, null, 2),
                                },
                            ],
                        };
                    }
                    case 'heartbeat': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.HeartbeatSchema, {
                            messageCount: rawArgs?.message_count,
                            personaId: rawArgs?.persona_id ?? session.persona,
                            force: rawArgs?.force,
                        });
                        // Return anchor every 10 messages or when forced
                        if (args.force || (args.messageCount > 0 && args.messageCount % 10 === 0)) {
                            const constitution = await this.client.getMergedConstitution(args.personaId);
                            const creedAttestation = this.client.getCreedAttestation(args.personaId);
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
                            return {
                                content: [
                                    {
                                        type: 'text',
                                        text: miniAnchor,
                                    },
                                ],
                            };
                        }
                        else {
                            // No anchor needed yet
                            return {
                                content: [
                                    {
                                        type: 'text',
                                        text: `[Heartbeat OK - Message ${args.messageCount}]`,
                                    },
                                ],
                            };
                        }
                    }
                    case 'perform_multi_scale_handshake': {
                        const args = (0, validation_js_1.validateToolArgs)(validation_js_1.MultiScaleHandshakeSchema, {
                            parties: handshakePartyArgs(rawArgs?.parties),
                            invariants: rawArgs?.invariants,
                        });
                        // Call the multi-scale handshake API endpoint
                        const response = await this.client.performMultiScaleHandshake(args.parties.map((p) => ({
                            entity_id: p.entityId,
                            scale: p.scale,
                            persona_id: p.personaId,
                            perspective: p.perspective,
                            adherence: p.adherence,
                            scopes: p.scopes,
                            agency: p.agency,
                            constraints: p.constraints,
                        })), args.invariants);
                        return {
                            content: [
                                {
                                    type: 'text',
                                    text: JSON.stringify(response, null, 2),
                                },
                            ],
                        };
                    }
                    default:
                        throw new Error(`Unknown tool: ${name}`);
                }
            }
            catch (error) {
                // SECURITY: Log error metadata without raw tool arguments; tool args can
                // contain prompts, user IDs, session IDs, or secrets.
                const errorContext = {
                    toolName: name,
                    argsRedacted: true,
                    persona: session.persona,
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
    async start() {
        if (this.transportType === 'http') {
            // HTTP transport mode
            this.warnIfBackendKeyGuardsNetworkBind();
            this.httpHandle = await (0, index_js_2.startHttpTransport)(() => this.createMcpServer(), {
                port: this.httpConfig.port,
                host: this.httpConfig.host,
                corsEnabled: this.httpConfig.cors,
                corsOrigins: this.httpConfig.corsOrigins,
                enableJsonResponse: this.httpConfig.enableJsonResponse ?? true,
                apiKey: this.inboundAuthToken(),
                stateless: this.httpConfig.stateless,
            });
            console.error('Creed Space MCP Server started (HTTP transport)');
            console.error(`Active persona: ${this.currentPersona}`);
            console.error(`Listening on: http://${this.httpConfig.host}:${this.httpConfig.port}/mcp`);
        }
        else {
            // Default stdio transport mode
            const transport = new stdio_js_1.StdioServerTransport();
            await this.server.connect(transport);
            // Log to stderr so it doesn't interfere with stdio protocol
            console.error('Creed Space MCP Server started (stdio transport)');
            console.error(`Active persona: ${this.currentPersona}`);
        }
    }
    async stop() {
        if (this.httpHandle) {
            await this.httpHandle.close();
            this.httpHandle = undefined;
        }
        await this.server.close();
        console.error('Creed Space MCP Server stopped');
    }
    /**
     * The bearer token /mcp requires: http.authToken, then
     * CREEDSPACE_MCP_AUTH_TOKEN, then (deprecated compatibility) the backend API
     * key. Reusing the backend key means every MCP client must hold it.
     */
    inboundAuthToken() {
        return this.explicitInboundAuthToken() || this.client.getApiKey() || undefined;
    }
    explicitInboundAuthToken() {
        return this.httpConfig.authToken || process.env.CREEDSPACE_MCP_AUTH_TOKEN || undefined;
    }
    /**
     * Deprecation: on a network-reachable bind, /mcp guarded by the
     * backend CREEDSPACE_API_KEY hands that key to every MCP client. Logged once
     * per start. Version 2.0.0 retains this fallback.
     * Loopback binds stay key-free by design, so they are not warned.
     */
    warnIfBackendKeyGuardsNetworkBind() {
        if (this.explicitInboundAuthToken() ||
            !this.client.getApiKey() ||
            (0, loopback_js_1.isLoopbackHost)(this.httpConfig.host)) {
            return;
        }
        console.error(`[DEPRECATION] /mcp on non-loopback host "${this.httpConfig.host}" is guarded by the ` +
            'backend CREEDSPACE_API_KEY, so every MCP client must hold that key. Set ' +
            'CREEDSPACE_MCP_AUTH_TOKEN (or http.authToken) to a separate token. The requirement ' +
            'proposed for 1.2.0 remains advisory in 2.0.0.');
    }
    isStatelessHttp() {
        return this.transportType === 'http' && this.httpConfig.stateless === true;
    }
    getServer() {
        return this.server;
    }
}
exports.CreedSpaceMCPServer = CreedSpaceMCPServer;
