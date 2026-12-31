import { Persona, Constitution, MergedConstitution, CreedSpaceConfig } from './types.js';
type UvcQualities = {
    desired?: string[];
    disliked?: string[];
    never?: string[];
};
export declare class CreedSpaceClient {
    private config;
    private cache;
    private etagCache;
    /** Last merged creed hash (any persona), kept for the no-argument getters. */
    private creedHash;
    /** Merged creed hash per persona, so concurrent callers never swap them. */
    private creedHashes;
    private creedVersion;
    constructor(config?: Partial<CreedSpaceConfig>);
    /** Full SHA-256 hex digest; it is labelled "sha256:" wherever it is shown. */
    private computeCreedHash;
    private fetchWithCache;
    /**
     * The persona catalogue, from the public read-only widget route
     * (GET /api/v1/widget/personas, api_routers/widget.py). The session-gated
     * /api/v1/personas/list answers 401 to an API-key client, which broke every
     * persona-dependent tool.
     */
    private getCatalogue;
    getPersonas(): Promise<Persona[]>;
    /** A legacy alias ("anchor") resolves to the persona it was renamed to. */
    getPersona(personaId: string): Promise<Persona>;
    getConstitutions(requestedPersonaId?: string): Promise<Constitution[]>;
    private fetchConstitutionContent;
    private getPersonaDefaultConstitutions;
    private formatConstitutionName;
    getMergedConstitution(requestedPersonaId: string): Promise<MergedConstitution>;
    /**
     * Fetch a persona's UVC qualities (desired / disliked / never).
     *
     * They come with the public catalogue as `suggested_qualities`
     * (app_config/personas.py), because the persona detail route answers 401 to an
     * API key; `qualities` is accepted too so a future rename does not silently
     * empty the list. Returns null only when the catalogue has no such persona. An
     * entry without either field yields `{}` (no `qualities`), which callers must
     * treat as "not verified", never as "no forbidden qualities".
     */
    getUvcQualities(requestedPersonaId: string): Promise<{
        qualities?: UvcQualities;
    } | null>;
    getSystemPrompt(personaId: string): Promise<string>;
    clearCache(): void;
    /**
     * The merged creed hash for a persona (or, with no argument, the most
     * recently merged one). Null until that persona's constitution is merged.
     */
    getCreedHash(personaId?: string): string | null;
    getCreedVersion(): string;
    getCreedAttestation(personaId?: string): string;
    setPersona(personaId: string): void;
    getCurrentPersona(): string;
    performMultiScaleHandshake(parties: Array<{
        entity_id: string;
        scale: string;
        /** @deprecated The route does not read it; accepted for old callers and not sent. */
        capabilities?: string[];
        persona_id?: string;
        perspective?: string;
        adherence?: number;
        scopes?: string[];
        agency?: number;
        constraints?: number;
    }>, invariants?: string[]): Promise<unknown>;
    getApiKey(): string | undefined;
    /** The resolved API origin (config, then CREEDSPACE_API_URL, then production). */
    getApiUrl(): string;
}
export {};
