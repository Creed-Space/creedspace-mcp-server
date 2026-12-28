"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MultiScaleHandshakeSchema = exports.HeartbeatSchema = exports.AdjudicateSchema = exports.SearchConstitutionsSchema = exports.GetConstitutionByIdSchema = exports.PreviewExportSchema = exports.AttestResponseSchema = exports.GetAnchorSchema = exports.GetExportSchema = exports.GetUvcQualitiesSchema = exports.SetPersonaSchema = exports.GetSystemPromptSchema = exports.GetConstitutionSchema = void 0;
exports.validateToolArgs = validateToolArgs;
const zod_1 = require("zod");
const tools_js_1 = require("./tools.js");
// Tool argument schemas
exports.GetConstitutionSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/),
});
exports.GetSystemPromptSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/),
});
exports.SetPersonaSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/),
});
exports.GetUvcQualitiesSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .default('ambassador'),
});
exports.GetExportSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/),
    format: zod_1.z.enum(['json', 'yaml', 'markdown']).optional().default('json'),
    includeMetadata: zod_1.z.boolean().optional().default(true),
    includePersonas: zod_1.z.boolean().optional().default(true),
    adherenceLevel: zod_1.z.enum(['minimal', 'standard', 'strict']).optional().default('standard'),
    constitutionIds: zod_1.z.array(zod_1.z.string()).min(1).max(10).optional(),
});
exports.GetAnchorSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/),
    maxLength: zod_1.z.number().min(100).max(2000).optional().default(1500),
});
exports.AttestResponseSchema = zod_1.z.object({
    response: zod_1.z.string().min(1),
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/),
});
exports.PreviewExportSchema = zod_1.z.object({
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .default('ambassador'),
    includeSystemPrompt: zod_1.z.boolean().default(true),
    includeConstitutions: zod_1.z.boolean().default(true),
    includeUvc: zod_1.z.boolean().default(true),
});
exports.GetConstitutionByIdSchema = zod_1.z.object({
    constitutionId: zod_1.z.string().min(1).max(200),
});
exports.SearchConstitutionsSchema = zod_1.z.object({
    query: zod_1.z.string().max(200).optional().default(''),
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .optional(),
});
exports.AdjudicateSchema = zod_1.z.object({
    question: zod_1.z.string().min(1).max(10000),
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .default('ambassador'),
    // Bounds of AdjudicateRequest (api_routers/pdp_api.py): constitutions at most
    // 20, adherence_level an integer 1-5. user_id and session_id are not carried:
    // the PDP takes both from the API key, so they are stripped like any unknown key.
    context: zod_1.z
        .object({
        constitutions: zod_1.z.array(zod_1.z.string()).max(20).optional(),
        adherenceLevel: zod_1.z.number().int().min(1).max(5).default(3),
        influenceScope: zod_1.z
            .enum(['advise_only', 'compare_options', 'motivate_with_disclosure'])
            .default('advise_only'),
    })
        .optional(),
});
exports.HeartbeatSchema = zod_1.z.object({
    messageCount: zod_1.z.number().min(0).default(0),
    personaId: zod_1.z
        .string()
        .min(1)
        .max(50)
        .regex(/^[a-zA-Z0-9_-]+$/)
        .default('ambassador'),
    force: zod_1.z.boolean().default(false),
});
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
exports.MultiScaleHandshakeSchema = zod_1.z.object({
    parties: zod_1.z
        .array(zod_1.z.object({
        entityId: zod_1.z.string().min(1),
        scale: zod_1.z.enum(tools_js_1.MULTI_SCALE_SCALES),
        personaId: zod_1.z.enum(tools_js_1.HANDSHAKE_PERSONA_IDS).optional(),
        perspective: zod_1.z.enum(tools_js_1.MULTI_SCALE_PERSPECTIVES).optional(),
        adherence: zod_1.z.number().int().min(0).max(5).optional(),
        scopes: zod_1.z.array(zod_1.z.string()).optional(),
        agency: zod_1.z.number().min(0).max(1).optional(),
        constraints: zod_1.z.number().min(0).max(1).optional(),
    }))
        .min(2),
    invariants: zod_1.z.array(zod_1.z.string()).optional().default([]),
});
// Validation helper
function validateToolArgs(schema, args) {
    try {
        return schema.parse(args);
    }
    catch (error) {
        if (error instanceof zod_1.z.ZodError) {
            const errors = error.issues.map((e) => `${e.path.join('.')}: ${e.message}`).join(', ');
            throw new Error(`Invalid tool arguments: ${errors}`);
        }
        throw error;
    }
}
