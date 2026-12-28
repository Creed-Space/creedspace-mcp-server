import { z } from 'zod';
export declare const GetConstitutionSchema: z.ZodObject<{
    personaId: z.ZodString;
}, z.core.$strip>;
export declare const GetSystemPromptSchema: z.ZodObject<{
    personaId: z.ZodString;
}, z.core.$strip>;
export declare const SetPersonaSchema: z.ZodObject<{
    personaId: z.ZodString;
}, z.core.$strip>;
export declare const GetUvcQualitiesSchema: z.ZodObject<{
    personaId: z.ZodDefault<z.ZodString>;
}, z.core.$strip>;
export declare const GetExportSchema: z.ZodObject<{
    personaId: z.ZodString;
    format: z.ZodDefault<z.ZodOptional<z.ZodEnum<{
        json: "json";
        yaml: "yaml";
        markdown: "markdown";
    }>>>;
    includeMetadata: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    includePersonas: z.ZodDefault<z.ZodOptional<z.ZodBoolean>>;
    adherenceLevel: z.ZodDefault<z.ZodOptional<z.ZodEnum<{
        minimal: "minimal";
        standard: "standard";
        strict: "strict";
    }>>>;
    constitutionIds: z.ZodOptional<z.ZodArray<z.ZodString>>;
}, z.core.$strip>;
export declare const GetAnchorSchema: z.ZodObject<{
    personaId: z.ZodString;
    maxLength: z.ZodDefault<z.ZodOptional<z.ZodNumber>>;
}, z.core.$strip>;
export declare const AttestResponseSchema: z.ZodObject<{
    response: z.ZodString;
    personaId: z.ZodString;
}, z.core.$strip>;
export declare const PreviewExportSchema: z.ZodObject<{
    personaId: z.ZodDefault<z.ZodString>;
    includeSystemPrompt: z.ZodDefault<z.ZodBoolean>;
    includeConstitutions: z.ZodDefault<z.ZodBoolean>;
    includeUvc: z.ZodDefault<z.ZodBoolean>;
}, z.core.$strip>;
export declare const GetConstitutionByIdSchema: z.ZodObject<{
    constitutionId: z.ZodString;
}, z.core.$strip>;
export declare const SearchConstitutionsSchema: z.ZodObject<{
    query: z.ZodDefault<z.ZodOptional<z.ZodString>>;
    personaId: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export declare const AdjudicateSchema: z.ZodObject<{
    question: z.ZodString;
    personaId: z.ZodDefault<z.ZodString>;
    context: z.ZodOptional<z.ZodObject<{
        constitutions: z.ZodOptional<z.ZodArray<z.ZodString>>;
        adherenceLevel: z.ZodDefault<z.ZodNumber>;
        influenceScope: z.ZodDefault<z.ZodEnum<{
            advise_only: "advise_only";
            compare_options: "compare_options";
            motivate_with_disclosure: "motivate_with_disclosure";
        }>>;
    }, z.core.$strip>>;
}, z.core.$strip>;
export declare const HeartbeatSchema: z.ZodObject<{
    messageCount: z.ZodDefault<z.ZodNumber>;
    personaId: z.ZodDefault<z.ZodString>;
    force: z.ZodDefault<z.ZodBoolean>;
}, z.core.$strip>;
/**
 * Mirrors what POST /api/v1/safety-stack/multi-scale/handshake reads per party
 * (api_routers/safety_stack_api.py perform_multi_scale_handshake and its
 * _handshake_* helpers): at least two parties; a scale from AlignmentScale; an
 * optional persona id with a rule set (default ambassador); an optional
 * perspective from Perspective (default user); adherence an integer 0-5
 * (default 5); scopes a list of strings (default ["W"]); agency and
 * constraints from 0 to 1 (default 0.5). The tool surface spells these
 * snake_case; server.ts maps them here. Unknown keys, such as the
 * `capabilities` the route does not read, are stripped.
 */
export declare const MultiScaleHandshakeSchema: z.ZodObject<{
    parties: z.ZodArray<z.ZodObject<{
        entityId: z.ZodString;
        scale: z.ZodEnum<{
            micro: "micro";
            meso: "meso";
            macro: "macro";
            individual: "individual";
            team: "team";
            org: "org";
            market: "market";
            ecosystem: "ecosystem";
            regulator: "regulator";
        }>;
        personaId: z.ZodOptional<z.ZodEnum<{
            ambassador: "ambassador";
            nanny: "nanny";
            sentinel: "sentinel";
            godparent: "godparent";
            muse: "muse";
            mediator: "mediator";
            anchor: "anchor";
        }>>;
        perspective: z.ZodOptional<z.ZodEnum<{
            ecosystem: "ecosystem";
            regulator: "regulator";
            user: "user";
            counterparty: "counterparty";
            bystander: "bystander";
        }>>;
        adherence: z.ZodOptional<z.ZodNumber>;
        scopes: z.ZodOptional<z.ZodArray<z.ZodString>>;
        agency: z.ZodOptional<z.ZodNumber>;
        constraints: z.ZodOptional<z.ZodNumber>;
    }, z.core.$strip>>;
    invariants: z.ZodDefault<z.ZodOptional<z.ZodArray<z.ZodString>>>;
}, z.core.$strip>;
export type GetConstitutionArgs = z.infer<typeof GetConstitutionSchema>;
export type GetSystemPromptArgs = z.infer<typeof GetSystemPromptSchema>;
export type SetPersonaArgs = z.infer<typeof SetPersonaSchema>;
export type GetUvcQualitiesArgs = z.infer<typeof GetUvcQualitiesSchema>;
export type GetExportArgs = z.infer<typeof GetExportSchema>;
export type GetAnchorArgs = z.infer<typeof GetAnchorSchema>;
export type AttestResponseArgs = z.infer<typeof AttestResponseSchema>;
export type PreviewExportArgs = z.infer<typeof PreviewExportSchema>;
export type GetConstitutionByIdArgs = z.infer<typeof GetConstitutionByIdSchema>;
export type SearchConstitutionsArgs = z.infer<typeof SearchConstitutionsSchema>;
export type AdjudicateArgs = z.infer<typeof AdjudicateSchema>;
export type HeartbeatArgs = z.infer<typeof HeartbeatSchema>;
export type MultiScaleHandshakeArgs = z.infer<typeof MultiScaleHandshakeSchema>;
export declare function validateToolArgs<T extends z.ZodTypeAny>(schema: T, args: unknown): z.output<T>;
