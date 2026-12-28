"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeMcpServerConfigForLog = sanitizeMcpServerConfigForLog;
const REDACTED = '[REDACTED]';
function sanitizeMcpServerConfigForLog(config) {
    return redactSecretKeys(config);
}
function redactSecretKeys(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    const redacted = {};
    for (const [key, nestedValue] of Object.entries(value)) {
        if (isSecretKey(key)) {
            redacted[key] = nestedValue ? REDACTED : nestedValue;
        }
        else if (nestedValue && typeof nestedValue === 'object' && !Array.isArray(nestedValue)) {
            redacted[key] = redactSecretKeys(nestedValue);
        }
        else {
            redacted[key] = nestedValue;
        }
    }
    return redacted;
}
function isSecretKey(key) {
    return /(?:api[-_]?key|token|secret|password|credential)/i.test(key);
}
