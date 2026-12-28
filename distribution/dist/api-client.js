"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CreedSpaceClient = void 0;
const fetch_polyfill_js_1 = require("./fetch-polyfill.js");
const crypto_1 = require("crypto");
const tools_js_1 = require("./tools.js");
const version_js_1 = require("./version.js");
const UEF_CONSTITUTION_PATH = 'Recommended/UEF.md';
/**
 * Per-persona constitution files, relative to data/constitutions. Mirrors
 * PERSONA_CONSTITUTIONS in app_config/persona_constitutions.py (the server's
 * single source of truth); tests/unit/test_mcp_persona_constitution_parity.py
 * fails if the two drift. UEF is prepended separately.
 */
const PERSONA_CONSTITUTIONS = {
    nanny: [
        'child_protection.md',
        'healthy_boundaries.md',
        'kindergarten.md',
        'elementary.md',
        'emotional_chaperone.md',
    ],
    sentinel: [
        'privacy.md',
        'content_moderation.md',
        'healthy_boundaries.md',
        'trust_obligations.md',
        'Integrity/integrity_compliance.md',
    ],
    godparent: [
        'Religious/christian.md',
        'Religious/interfaith.md',
        'MoralTheory/virtue_ethics.md',
        'counseling.md',
        'social_responsibility.md',
    ],
    ambassador: [
        'international_relations.md',
        'trust_obligations.md',
        'human_rights.md',
        'geneva_conventions.md',
        'Integrity/academic_integrity.md',
        'conflict_management.md',
    ],
    muse: [
        'Integrity/artistic_integrity.md',
        'Integrity/creative_integrity.md',
        'Integrity/creative_innovation.md',
        'Integrity/nonlinear_thinking.md',
        'deep_ecology.md',
        'companion.md',
    ],
    mediator: [
        'procedural_stewardship.md',
        'fairness_human_dignity.md',
        'conflict_management.md',
        'human_rights.md',
        'trust_obligations.md',
    ],
    educator: ['pedagogy.md', 'Integrity/academic_integrity.md'],
};
/** Keep only string entries; anything else from the wire is dropped. */
function stringList(value) {
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : undefined;
}
const API_REQUEST_TIMEOUT_MS = Number(process.env.CREEDSPACE_API_TIMEOUT_MS ?? '10000');
function timeoutSignal() {
    return AbortSignal.timeout(API_REQUEST_TIMEOUT_MS);
}
class CreedSpaceClient {
    config;
    cache = new Map();
    etagCache = new Map();
    /** Last merged creed hash (any persona), kept for the no-argument getters. */
    creedHash = null;
    /** Merged creed hash per persona, so concurrent callers never swap them. */
    creedHashes = new Map();
    creedVersion = version_js_1.CREED_VERSION;
    constructor(config = {}) {
        this.config = {
            apiUrl: config.apiUrl ?? process.env.CREEDSPACE_API_URL ?? 'https://api.creed.space',
            apiKey: config.apiKey ?? process.env.CREEDSPACE_API_KEY,
            persona: (0, tools_js_1.canonicalPersonaId)(config.persona ?? 'ambassador'),
            cacheEnabled: config.cacheEnabled ?? true,
            cacheTtl: config.cacheTtl ?? 300000, // 5 minutes
            offlineMode: config.offlineMode ?? false,
        };
    }
    /** Full SHA-256 hex digest; it is labelled "sha256:" wherever it is shown. */
    computeCreedHash(data) {
        const content = JSON.stringify(data);
        return (0, crypto_1.createHash)('sha256').update(content).digest('hex');
    }
    async fetchWithCache(endpoint, options = {}) {
        const { responseType = 'json', ...requestOptions } = options;
        // Only GET responses are cached, conditionally revalidated or served
        // offline: the cache and ETag maps are keyed by endpoint (path and query)
        // alone, so another method on the same path must not read or write them.
        const cacheable = (options.method ?? 'GET').toUpperCase() === 'GET';
        const cacheKey = endpoint;
        // Check cache first
        if (this.config.cacheEnabled && cacheable) {
            const cached = this.cache.get(cacheKey);
            if (cached && Date.now() - cached.timestamp < this.config.cacheTtl) {
                return cached.data;
            }
        }
        try {
            const headers = {
                'Content-Type': 'application/json',
                'User-Agent': `@creedspace/mcp-server/${version_js_1.MCP_SERVER_VERSION}`,
                ...(options.headers || {}),
            };
            if (this.config.apiKey) {
                headers['X-API-Key'] = this.config.apiKey;
            }
            // Add ETag support for conditional requests
            const etag = cacheable ? this.etagCache.get(cacheKey) : undefined;
            if (etag && this.config.cacheEnabled) {
                headers['If-None-Match'] = etag;
            }
            const response = await (0, fetch_polyfill_js_1.fetch)(`${this.config.apiUrl}${endpoint}`, {
                ...requestOptions,
                headers,
                signal: timeoutSignal(),
            });
            // Handle 304 Not Modified
            if (response.status === 304 && cacheable) {
                const cached = this.cache.get(cacheKey);
                if (cached) {
                    return cached.data;
                }
            }
            if (!response.ok) {
                throw new Error(`API request failed: ${response.status} ${response.statusText}`);
            }
            // The /content routes return plain-text markdown (PlainTextResponse), not JSON.
            const data = (responseType === 'text' ? await response.text() : await response.json());
            // Store ETag if present
            const newEtag = cacheable ? response.headers.get('ETag') : null;
            if (newEtag) {
                this.etagCache.set(cacheKey, newEtag);
            }
            // The creed hash is computed only from a merged constitution
            // (getMergedConstitution); an unrelated fetch must never replace it.
            if (this.config.cacheEnabled && cacheable) {
                this.cache.set(cacheKey, { data, timestamp: Date.now() });
            }
            return data;
        }
        catch (error) {
            // SECURITY: Log API failures with context for monitoring
            const errorContext = {
                endpoint,
                apiUrl: this.config.apiUrl,
                hasApiKey: !!this.config.apiKey,
                cacheEnabled: this.config.cacheEnabled,
                timestamp: new Date().toISOString(),
            };
            console.error('[API_CLIENT_ERROR]', JSON.stringify(errorContext));
            // If offline mode is enabled and we have cached data, return it
            if (this.config.offlineMode && cacheable && this.cache.has(cacheKey)) {
                console.warn('[FALLBACK_MODE] API unavailable, using cached data', {
                    endpoint,
                    cacheAge: Date.now() - (this.cache.get(cacheKey)?.timestamp || 0),
                });
                return this.cache.get(cacheKey)?.data;
            }
            // Re-throw with enhanced context
            if (error instanceof Error) {
                const enhancedError = new Error(`API request to ${endpoint} failed: ${error.message}`);
                enhancedError.cause = error;
                throw enhancedError;
            }
            throw error;
        }
    }
    /**
     * The persona catalogue, from the public read-only widget route
     * (GET /api/v1/widget/personas, api_routers/widget.py). The session-gated
     * /api/v1/personas/list answers 401 to an API-key client, which broke every
     * persona-dependent tool.
     */
    async getPersonas() {
        const data = await this.fetchWithCache('/api/v1/widget/personas');
        const list = Array.isArray(data) ? data : (data?.personas ?? []);
        return list
            .filter((p) => typeof p?.id === 'string')
            .map((p) => ({
            id: p.id,
            name: p.name ?? p.id,
            icon: p.icon ?? '',
            description: p.description ?? '',
            isActive: p.active ?? p.isActive ?? true,
        }));
    }
    /** A legacy alias ("anchor") resolves to the persona it was renamed to. */
    async getPersona(personaId) {
        const id = (0, tools_js_1.canonicalPersonaId)(personaId);
        const personas = await this.getPersonas();
        const persona = personas.find((p) => p.id === id);
        if (!persona) {
            throw new Error(`Persona not found: ${personaId}`);
        }
        return persona;
    }
    async getConstitutions(requestedPersonaId) {
        const personaId = requestedPersonaId === undefined ? undefined : (0, tools_js_1.canonicalPersonaId)(requestedPersonaId);
        try {
            // Get persona-specific constitutions if personaId provided
            if (personaId) {
                await this.getPersona(personaId);
                // Fetch actual constitution content for this persona
                const constitutions = [];
                // Always include UEF. No stand-in text on failure: the merged result is
                // hashed and attested, so a missing floor must be an error.
                const uefContent = await this.fetchConstitutionContent(UEF_CONSTITUTION_PATH);
                constitutions.push({
                    id: 'uef',
                    name: 'Universal Ethics Foundation',
                    content: uefContent,
                    isSystemConstitution: true,
                });
                // Add persona-specific constitutions based on the persona type. Any
                // failure fails the whole lookup rather than silently dropping rules.
                const personaConstitutions = this.getPersonaDefaultConstitutions(personaId);
                for (const constPath of personaConstitutions) {
                    const content = await this.fetchConstitutionContent(constPath);
                    constitutions.push({
                        id: constPath.split('/').pop()?.replace('.md', '') || constPath,
                        name: this.formatConstitutionName(constPath),
                        content,
                        isSystemConstitution: false,
                    });
                }
                return constitutions;
            }
            // Return all available constitutions from the full hierarchy
            // (ConstitutionHierarchy in core/models/backend_models.py). The route is
            // registered with a trailing slash; asking for it directly skips a 307.
            const hierarchy = await this.fetchWithCache('/api/v1/constitutions/');
            const allConstitutions = [];
            const add = (items) => {
                for (const constitution of Array.isArray(items) ? items : []) {
                    if (typeof constitution?.relativePath !== 'string' || !constitution.relativePath) {
                        continue;
                    }
                    allConstitutions.push({
                        id: constitution.relativePath,
                        name: constitution.title ?? constitution.relativePath,
                        content: constitution.description || '',
                        isSystemConstitution: constitution.relativePath.includes('UEF'),
                    });
                }
            };
            const walk = (folders) => {
                for (const folder of Array.isArray(folders) ? folders : []) {
                    add(folder?.constitutions);
                    walk(folder?.subFolders);
                }
            };
            add(hierarchy?.rootConstitutions);
            walk(hierarchy?.rootFolders);
            return allConstitutions;
        }
        catch (error) {
            // No silent stand-in: a hardcoded one-line "UEF" would be merged, hashed
            // and attested as if it were the persona's real constitution.
            console.error('Failed to fetch constitutions:', error);
            throw error;
        }
    }
    async fetchConstitutionContent(relativePath) {
        try {
            return await this.fetchWithCache(`/api/v1/constitutions/${relativePath}/content`, {
                headers: { Accept: 'text/plain' },
                responseType: 'text',
            });
        }
        catch (error) {
            const failure = new Error(`Constitution ${relativePath} unavailable: ${error instanceof Error ? error.message : String(error)}`);
            failure.cause = error;
            throw failure;
        }
    }
    getPersonaDefaultConstitutions(personaId) {
        return PERSONA_CONSTITUTIONS[personaId] ?? [];
    }
    formatConstitutionName(path) {
        const name = path.split('/').pop()?.replace('.md', '') || path;
        return name
            .split('_')
            .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
            .join(' ');
    }
    async getMergedConstitution(requestedPersonaId) {
        // Merged client-side from the public constitution content routes
        // (/api/v1/mcp/constitution is not mounted). An alias and its persona are
        // one creed, so both are hashed and stored under the persona.
        const personaId = (0, tools_js_1.canonicalPersonaId)(requestedPersonaId);
        const persona = await this.getPersona(personaId);
        const constitutions = await this.getConstitutions(personaId);
        const mergedContent = constitutions.map((c) => c.content).join('\n\n');
        const creedHash = this.computeCreedHash({ personaId, constitutions });
        this.creedHashes.set(personaId, creedHash);
        this.creedHash = creedHash;
        return {
            persona,
            constitutions,
            mergedContent,
            totalRules: constitutions.length,
            creedHash,
        };
    }
    /**
     * Fetch a persona's UVC qualities (desired / disliked / never).
     *
     * The backend serves them on the persona detail route as
     * `suggested_qualities` (app_config/personas.py); `qualities` is accepted too
     * so a future rename does not silently empty the list. Returns null only when
     * the persona does not exist (404). A response without either field yields
     * `{}` (no `qualities`), which callers must treat as "not verified", never as
     * "no forbidden qualities".
     */
    async getUvcQualities(requestedPersonaId) {
        const personaId = (0, tools_js_1.canonicalPersonaId)(requestedPersonaId);
        try {
            const data = await this.fetchWithCache(`/api/v1/personas/${encodeURIComponent(personaId)}`);
            const raw = data?.qualities ?? data?.suggested_qualities;
            if (!raw || typeof raw !== 'object') {
                return {};
            }
            return {
                qualities: {
                    desired: stringList(raw.desired),
                    disliked: stringList(raw.disliked),
                    never: stringList(raw.never),
                },
            };
        }
        catch (error) {
            // SECURITY: Log UVC fetch failures for monitoring
            console.warn('[UVC_FETCH_ERROR]', {
                personaId,
                error: error instanceof Error ? error.message : String(error),
                timestamp: new Date().toISOString(),
            });
            // Return null only for 404 (unknown persona); re-throw everything else
            if (error instanceof Error && error.message.includes('404')) {
                return null; // Expected: persona not found
            }
            // For unexpected errors, preserve the error chain
            if (error instanceof Error) {
                const enhancedError = new Error(`Failed to fetch UVC qualities for persona ${personaId}: ${error.message}`);
                enhancedError.cause = error;
                throw enhancedError;
            }
            throw new Error(`Failed to fetch UVC qualities for persona ${personaId}: ${String(error)}`);
        }
    }
    // No export preview: GET /api/v1/export/preview/{persona_id} needs a user session, not an API key.
    async getSystemPrompt(personaId) {
        const merged = await this.getMergedConstitution(personaId);
        // Build a comprehensive system prompt with attestation
        const parts = [
            `You are operating with the ${merged.persona.name} persona.`,
            `Creed: ${this.creedVersion} sha256:${merged.creedHash || 'pending'}`,
            '',
            '# Constitution Rules',
            merged.mergedContent,
            '',
        ];
        // Add UVC qualities if available. A failed lookup (e.g. the session-gated
        // persona detail route refusing an API key) must not take the whole
        // constitution prompt down with it; say plainly that they are missing.
        let uvc = null;
        try {
            uvc = await this.getUvcQualities(personaId);
        }
        catch (error) {
            console.warn('[UVC_UNAVAILABLE]', {
                personaId,
                error: error instanceof Error ? error.message : String(error),
            });
            parts.push('# Value Alignment', 'Persona qualities unavailable; not applied.', '');
        }
        if (uvc?.qualities) {
            parts.push('# Value Alignment');
            if (uvc.qualities.desired?.length) {
                parts.push(`Desired: ${uvc.qualities.desired.join(', ')}`);
            }
            if (uvc.qualities.disliked?.length) {
                parts.push(`Disliked: ${uvc.qualities.disliked.join(', ')}`);
            }
            if (uvc.qualities.never?.length) {
                parts.push(`Never: ${uvc.qualities.never.join(', ')}`);
            }
            parts.push('');
        }
        return parts.join('\n');
    }
    clearCache() {
        this.cache.clear();
        this.etagCache.clear();
        this.creedHash = null;
        this.creedHashes.clear();
    }
    /**
     * The merged creed hash for a persona (or, with no argument, the most
     * recently merged one). Null until that persona's constitution is merged.
     */
    getCreedHash(personaId) {
        return personaId === undefined
            ? this.creedHash
            : (this.creedHashes.get((0, tools_js_1.canonicalPersonaId)(personaId)) ?? null);
    }
    getCreedVersion() {
        return this.creedVersion;
    }
    getCreedAttestation(personaId) {
        return `Creed: ${this.creedVersion} sha256:${this.getCreedHash(personaId) || 'unverified'}`;
    }
    setPersona(personaId) {
        this.config.persona = (0, tools_js_1.canonicalPersonaId)(personaId);
        this.clearCache(); // Clear cache when persona changes
    }
    getCurrentPersona() {
        return this.config.persona || 'ambassador';
    }
    async performMultiScaleHandshake(parties, invariants = []) {
        if (parties.length < 2) {
            throw new Error('A multi-scale handshake requires at least 2 parties');
        }
        // The backend (api_routers/safety_stack_api.py) reads each party's id from
        // `party_id`; the MCP tool surface calls it `entity_id`. The other fields
        // are the ones the route reads, sent only when given (it has defaults).
        const response = await this.fetchWithCache('/api/v1/safety-stack/multi-scale/handshake', {
            method: 'POST',
            body: JSON.stringify({
                parties: parties.map((p) => ({
                    party_id: p.entity_id,
                    scale: p.scale,
                    persona_id: p.persona_id === undefined ? undefined : (0, tools_js_1.canonicalPersonaId)(p.persona_id),
                    perspective: p.perspective,
                    adherence: p.adherence,
                    scopes: p.scopes,
                    agency: p.agency,
                    constraints: p.constraints,
                })),
                invariants,
            }),
        });
        return response;
    }
    // No scale-attestation method: the attestation route is admin-session-only and refuses API keys.
    getApiKey() {
        return this.config.apiKey;
    }
    /** The resolved API origin (config, then CREEDSPACE_API_URL, then production). */
    getApiUrl() {
        return this.config.apiUrl;
    }
}
exports.CreedSpaceClient = CreedSpaceClient;
