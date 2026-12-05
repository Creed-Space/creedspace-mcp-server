import { fetch } from './fetch-polyfill.js';
import { createHash } from 'crypto';
import {
  Persona,
  Constitution,
  MergedConstitution,
  ExportConfig,
  CreedSpaceConfig,
} from './types.js';
import type { CacheEntry } from './types/api.js';
import { CREED_VERSION, MCP_SERVER_VERSION } from './version.js';

const configuredTimeout = Number(process.env.CREEDSPACE_API_TIMEOUT_MS ?? '10000');
const API_REQUEST_TIMEOUT_MS =
  Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 10000;

function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(API_REQUEST_TIMEOUT_MS);
}

function diagnosticUrl(value: string, part: 'origin' | 'pathname'): string {
  try {
    return new URL(value, part === 'pathname' ? 'https://diagnostic.invalid' : undefined)[part];
  } catch {
    return '[invalid URL]';
  }
}

export class CreedSpaceClient {
  private config: CreedSpaceConfig;
  private cache: Map<string, CacheEntry> = new Map();
  private etagCache: Map<string, string> = new Map();
  private creedHash: string | null = null;
  private creedVersion: string = CREED_VERSION;

  constructor(config: Partial<CreedSpaceConfig> = {}) {
    this.config = {
      apiUrl: config.apiUrl ?? process.env.CREEDSPACE_API_URL ?? 'https://api.creed.space',
      apiKey: config.apiKey ?? process.env.CREEDSPACE_API_KEY,
      persona: config.persona ?? 'ambassador',
      cacheEnabled: config.cacheEnabled ?? true,
      cacheTtl: config.cacheTtl ?? 300000, // 5 minutes
      offlineMode: config.offlineMode ?? false,
    };
  }

  private computeCreedHash(data: unknown): string {
    const canonicalize = (value: unknown): unknown => {
      if (Array.isArray(value)) {
        return value.map(canonicalize);
      }
      if (value && typeof value === 'object') {
        return Object.fromEntries(
          Object.entries(value as Record<string, unknown>)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonicalize(item)])
        );
      }
      return value;
    };
    const content = JSON.stringify(canonicalize(data));
    return createHash('sha256').update(content).digest('hex');
  }

  private async fetchWithCache<T = unknown>(
    endpoint: string,
    options: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      responseType?: 'json' | 'text';
      bypassCache?: boolean;
    } = {}
  ): Promise<T> {
    const method = (options.method ?? 'GET').toUpperCase();
    const { bypassCache = false, ...fetchOptions } = options;
    const cacheable = method === 'GET' && !bypassCache;
    const requestHeaders = Object.entries(options.headers ?? {}).sort(([a], [b]) =>
      a.localeCompare(b)
    );
    const cacheKey = JSON.stringify([
      method,
      endpoint,
      requestHeaders,
      options.body ?? null,
      options.responseType ?? 'json',
    ]);

    // Check cache first
    if (this.config.cacheEnabled && cacheable) {
      const cached = this.cache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < this.config.cacheTtl) {
        return cached.data as T;
      }
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'User-Agent': `@creedspace/mcp-server/${MCP_SERVER_VERSION}`,
        ...((options.headers || {}) as Record<string, string>),
      };

      if (this.config.apiKey) {
        headers['X-API-Key'] = this.config.apiKey;
      }

      // Add ETag support for conditional requests
      const etag = cacheable ? this.etagCache.get(cacheKey) : undefined;
      if (etag && this.config.cacheEnabled) {
        headers['If-None-Match'] = etag;
      }

      const response = await fetch(`${this.config.apiUrl}${endpoint}`, {
        ...fetchOptions,
        headers,
        signal: timeoutSignal(),
      });

      // Handle 304 Not Modified
      if (cacheable && response.status === 304) {
        const cached = this.cache.get(cacheKey);
        if (cached) {
          return cached.data as T;
        }
      }

      if (!response.ok) {
        throw new Error(`API request failed: ${response.status} ${response.statusText}`);
      }

      const data = (
        options.responseType === 'text' ? await response.text() : await response.json()
      ) as T;

      // Store ETag if present
      const newEtag = response.headers.get('ETag');
      if (cacheable && newEtag) {
        this.etagCache.set(cacheKey, newEtag);
      }

      if (this.config.cacheEnabled && cacheable) {
        this.cache.set(cacheKey, { data, timestamp: Date.now() });
      }

      return data;
    } catch (error) {
      // SECURITY: Log API failures with context for monitoring
      const errorContext = {
        endpoint: diagnosticUrl(endpoint, 'pathname'),
        apiUrl: diagnosticUrl(this.config.apiUrl, 'origin'),
        hasApiKey: !!this.config.apiKey,
        cacheEnabled: this.config.cacheEnabled,
        timestamp: new Date().toISOString(),
      };
      console.error('[API_CLIENT_ERROR]', JSON.stringify(errorContext));

      // If offline mode is enabled and we have cached data, return it
      if (cacheable && this.config.offlineMode && this.cache.has(cacheKey)) {
        console.warn('[FALLBACK_MODE] API unavailable, using cached data', {
          endpoint: diagnosticUrl(endpoint, 'pathname'),
          cacheAge: Date.now() - (this.cache.get(cacheKey)?.timestamp || 0),
        });
        return this.cache.get(cacheKey)?.data as T;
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

  async getPersonas(): Promise<Persona[]> {
    const data = await this.fetchWithCache<{ personas: Persona[] }>('/api/v1/personas/list');
    if (!data || !Array.isArray(data.personas)) {
      throw new Error('Invalid personas response from Creed Space API');
    }
    return data.personas;
  }

  async getPersona(personaId: string): Promise<Persona> {
    const personas = await this.getPersonas();
    const persona = personas.find((p) => p.id === personaId);
    if (!persona) {
      throw new Error(`Persona not found: ${personaId}`);
    }
    return persona;
  }

  async getConstitutions(personaId?: string): Promise<Constitution[]> {
    if (personaId) {
      await this.getPersona(personaId);

      const paths = ['Recommended/UEF.md', ...this.getPersonaDefaultConstitutions(personaId)];
      const constitutions: Constitution[] = [];
      for (const constitutionPath of paths) {
        const encodedPath = constitutionPath.split('/').map(encodeURIComponent).join('/');
        const content = await this.fetchWithCache<string>(
          `/api/v1/constitutions/${encodedPath}/content`,
          { headers: { Accept: 'text/plain' }, responseType: 'text' }
        );
        if (!content.trim()) {
          throw new Error(`Constitution content is empty: ${constitutionPath}`);
        }
        const isSystemConstitution = constitutionPath === 'Recommended/UEF.md';
        constitutions.push({
          id: isSystemConstitution
            ? 'uef'
            : constitutionPath.split('/').pop()?.replace('.md', '') || constitutionPath,
          name: isSystemConstitution
            ? 'Universal Ethics Foundation'
            : this.formatConstitutionName(constitutionPath),
          content,
          isSystemConstitution,
        });
      }
      return constitutions;
    }

    const hierarchy = await this.fetchWithCache<{
      directories?: Array<{
        constitutions?: Array<{
          relativePath: string;
          title: string;
          description?: string;
        }>;
      }>;
    }>('/api/v1/constitutions');
    if (!hierarchy || !Array.isArray(hierarchy.directories)) {
      throw new Error('Invalid constitution hierarchy from Creed Space API');
    }

    return hierarchy.directories.flatMap((dir) =>
      (dir.constitutions ?? []).map((constitution) => ({
        id: constitution.relativePath,
        name: constitution.title,
        content: constitution.description ?? '',
        isSystemConstitution: constitution.relativePath === 'Recommended/UEF.md',
      }))
    );
  }

  private getPersonaDefaultConstitutions(personaId: string): string[] {
    const defaults: Record<string, string[]> = {
      nanny: ['child_protection.md'],
      sentinel: ['privacy.md', 'trust_obligations.md'],
      godparent: ['Religious/interfaith.md'],
      ambassador: ['professional_standards.md'],
      muse: ['creative_provocation.md', 'Integrity/creative_integrity.md'],
      mediator: ['mediation_fairness.md', 'fairness_human_dignity.md'],
      educator: ['Integrity/academic_integrity.md', 'pedagogy.md'],
      custom: [],
    };
    return defaults[personaId] || [];
  }

  private formatConstitutionName(path: string): string {
    const name = path.split('/').pop()?.replace('.md', '') || path;
    return name
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  }

  async getConstitutionById(constitutionId: string): Promise<Constitution> {
    const constitutions = await this.getConstitutions();
    const constitution = constitutions.find((item) => item.id === constitutionId);
    if (!constitution) {
      throw new Error(`Constitution not found: ${constitutionId}`);
    }

    const encodedPath = constitution.id.split('/').map(encodeURIComponent).join('/');
    const content = await this.fetchWithCache<string>(
      `/api/v1/constitutions/${encodedPath}/content`,
      { headers: { Accept: 'text/plain' }, responseType: 'text' }
    );
    if (!content.trim()) {
      throw new Error(`Constitution content is empty: ${constitutionId}`);
    }
    return { ...constitution, content };
  }

  async getMergedConstitution(personaId: string): Promise<MergedConstitution> {
    const persona = await this.getPersona(personaId);
    const constitutions = await this.getConstitutions(personaId);

    const mergedContent = constitutions.map((c) => c.content).join('\n\n');
    this.creedHash = this.computeCreedHash({ personaId, constitutions });

    return {
      persona,
      constitutions,
      mergedContent,
      totalRules: constitutions.length,
      creedHash: this.creedHash,
    } as MergedConstitution;
  }

  async getUvcQualities(
    personaId: string
  ): Promise<{ qualities?: { desired?: string[]; disliked?: string[]; never?: string[] } } | null> {
    try {
      const data = await this.fetchWithCache<{
        qualities?: { desired?: string[]; disliked?: string[]; never?: string[] };
      }>(`/api/v1/uvc/${encodeURIComponent(personaId)}`);
      return data;
    } catch (error) {
      // SECURITY: Log UVC fetch failures for monitoring
      console.warn('[UVC_FETCH_ERROR]', {
        personaId,
        error: error instanceof Error ? error.message : String(error),
        timestamp: new Date().toISOString(),
      });

      // UVC might not be available for all personas - this is expected
      // Re-throw critical errors but return null for 404/not found
      if (error instanceof Error && error.message.includes('404')) {
        return null; // Expected: UVC not configured for this persona
      }

      // For unexpected errors, preserve the error chain
      if (error instanceof Error) {
        const enhancedError = new Error(
          `Failed to fetch UVC qualities for persona ${personaId}: ${error.message}`
        );
        enhancedError.cause = error;
        throw enhancedError;
      }

      throw new Error(`Failed to fetch UVC qualities for persona ${personaId}: ${String(error)}`);
    }
  }

  /** Read-only backend persona-configuration preview, without local cache replay. */
  async getExportPreview(config: ExportConfig): Promise<string> {
    const allowed = new Set([
      'personaId',
      'personaName',
      'includeSystemPrompt',
      'includeConstitutions',
      'includeUvc',
    ]);
    if (Object.keys(config).some((key) => !allowed.has(key))) {
      throw new Error(
        'Export preview does not support explicit selections or stored-export options'
      );
    }
    for (const value of [
      config.includeSystemPrompt,
      config.includeConstitutions,
      config.includeUvc,
    ]) {
      if (value !== undefined && value !== true) {
        throw new Error('Export preview does not support section exclusions');
      }
    }
    if (typeof config.personaId !== 'string' || !/^[a-zA-Z0-9_-]{1,50}$/.test(config.personaId)) {
      throw new Error('Invalid export preview persona ID');
    }

    const preview = await this.fetchWithCache<unknown>(
      `/api/v1/export/preview/${encodeURIComponent(config.personaId)}`,
      { method: 'GET', bypassCache: true }
    );
    if (preview === null || typeof preview !== 'object' || Array.isArray(preview)) {
      throw new Error('Invalid response format from export preview API');
    }
    return JSON.stringify(preview, null, 2);
  }

  async getSystemPrompt(personaId: string): Promise<string> {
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

    // Add UVC qualities if available
    const uvc = await this.getUvcQualities(personaId);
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

  clearCache(): void {
    this.cache.clear();
    this.etagCache.clear();
    this.creedHash = null;
  }

  getCreedHash(): string | null {
    return this.creedHash;
  }

  getCreedVersion(): string {
    return this.creedVersion;
  }

  getCreedAttestation(): string {
    return `Creed: ${this.creedVersion} sha256:${this.creedHash || 'unverified'}`;
  }

  setPersona(personaId: string): void {
    this.config.persona = personaId;
    this.clearCache(); // Clear cache when persona changes
  }

  getCurrentPersona(): string {
    return this.config.persona || 'ambassador';
  }

  async performMultiScaleHandshake(
    parties: Array<{
      party_id: string;
      scale: string;
      persona_id?: string;
      adherence?: number;
      scopes?: string[];
      agency?: number;
      constraints?: number;
      perspective?: string;
    }>,
    invariants: string[] = []
  ): Promise<unknown> {
    const response = await this.fetchWithCache('/api/v1/safety-stack/multi-scale/handshake', {
      method: 'POST',
      body: JSON.stringify({
        parties,
        invariants,
      }),
    });
    return response;
  }

  async getScaleAttestation(
    entityId: string,
    scale: string,
    includeChain: boolean = false
  ): Promise<unknown> {
    const params = new URLSearchParams({
      entity_id: entityId,
      scale,
      include_chain: includeChain.toString(),
    });

    const response = await this.fetchWithCache(
      `/api/v1/safety-stack/multi-scale/attestation?${params}`
    );
    return response;
  }

  getApiKey(): string | undefined {
    return this.config.apiKey;
  }
}
