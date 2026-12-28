"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assertCredentialFreeFileConfig = assertCredentialFreeFileConfig;
function assertCredentialFreeFileConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
        throw new Error('Configuration file must contain one JSON object');
    }
    if (Object.prototype.hasOwnProperty.call(config, 'apiKey')) {
        throw new Error('Configuration files must not contain apiKey; inject CREEDSPACE_API_KEY through the invoking process environment');
    }
    // baseUrl once routed the env-injected API key to a host that neither
    // CREEDSPACE_API_URL nor --url could override. apiUrl is the only endpoint.
    if (Object.prototype.hasOwnProperty.call(config, 'baseUrl')) {
        throw new Error('Configuration files must not contain baseUrl; set apiUrl instead');
    }
}
