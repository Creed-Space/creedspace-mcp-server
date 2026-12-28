"use strict";
/**
 * Centralized version constants for Creed Space MCP Server.
 *
 * This module provides a single source of truth for version numbers
 * used across the MCP server. Import from here to ensure consistency.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SCHEMA_VERSION = exports.MCP_PROTOCOL_VERSION = exports.MCP_SERVER_VERSION = exports.CREED_VERSION = void 0;
exports.getCreedAttestation = getCreedAttestation;
exports.getVersionInfo = getVersionInfo;
const types_js_1 = require("@modelcontextprotocol/sdk/types.js");
// Creed constitution version - semantic versioning
// Bump this when constitution format or rules change
exports.CREED_VERSION = '2.1.4';
// MCP server package version (should match package.json)
exports.MCP_SERVER_VERSION = '2.0.0';
// MCP protocol revision (a date, e.g. '2025-06-18'): the latest one the SDK
// this server is built on speaks. '0.3.0' was not an MCP revision.
exports.MCP_PROTOCOL_VERSION = types_js_1.LATEST_PROTOCOL_VERSION;
// Schema version - for data structure versioning
exports.SCHEMA_VERSION = 1;
/**
 * Generate a standardized creed attestation string.
 *
 * @param creedHash - Optional SHA256 hash of the creed content
 * @returns Attestation string in format "Creed: X.Y.Z sha256:hash"
 */
function getCreedAttestation(creedHash = null) {
    const hashValue = creedHash ?? 'unverified';
    return `Creed: ${exports.CREED_VERSION} sha256:${hashValue}`;
}
/**
 * Get all version information as an object.
 *
 * @returns Object containing all version constants
 */
function getVersionInfo() {
    return {
        creedVersion: exports.CREED_VERSION,
        mcpServerVersion: exports.MCP_SERVER_VERSION,
        mcpProtocolVersion: exports.MCP_PROTOCOL_VERSION,
        schemaVersion: exports.SCHEMA_VERSION,
    };
}
