import { Tool } from '@modelcontextprotocol/sdk/types.js';
/** The server's personas (app_config/persona_constitutions.py PERSONA_CONSTITUTIONS). */
export declare const PERSONA_IDS: readonly ["ambassador", "nanny", "sentinel", "godparent", "muse", "mediator", "educator"];
/**
 * Renamed personas, mapped to their current id as the backend's OpenAI-compatible
 * route does (_LEGACY_PERSONA_ALIASES in api_routers/openai_compat.py). No other
 * backend route knows these names, so they are resolved before any request.
 */
export declare const PERSONA_ALIASES: Readonly<Record<string, string>>;
/** AlignmentScale values (services/multi_scale_alignment.py); the route upper-cases them. */
export declare const MULTI_SCALE_SCALES: readonly ["micro", "meso", "macro", "individual", "team", "org", "market", "ecosystem", "regulator"];
/** Perspective values (services/multi_scale_alignment.py); the route upper-cases them. */
export declare const MULTI_SCALE_PERSPECTIVES: readonly ["user", "counterparty", "bystander", "regulator", "ecosystem"];
/**
 * Persona ids the handshake route has a rule set for (HANDSHAKE_PERSONA_CODES
 * in services/multi_scale_alignment.py). educator has none, so the route refuses it.
 */
export declare const HANDSHAKE_PERSONA_IDS: readonly ["ambassador", "nanny", "sentinel", "godparent", "muse", "mediator", "anchor"];
/** The current persona id for an id or a legacy alias; other ids pass through. */
export declare function canonicalPersonaId(personaId: string): string;
export declare const CREEDSPACE_TOOLS: Tool[];
