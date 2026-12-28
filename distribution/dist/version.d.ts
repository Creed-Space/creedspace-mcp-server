/**
 * Centralized version constants for Creed Space MCP Server.
 *
 * This module provides a single source of truth for version numbers
 * used across the MCP server. Import from here to ensure consistency.
 */
export declare const CREED_VERSION = "2.1.4";
export declare const MCP_SERVER_VERSION = "2.0.0";
export declare const MCP_PROTOCOL_VERSION: string;
export declare const SCHEMA_VERSION = 1;
/**
 * Generate a standardized creed attestation string.
 *
 * @param creedHash - Optional SHA256 hash of the creed content
 * @returns Attestation string in format "Creed: X.Y.Z sha256:hash"
 */
export declare function getCreedAttestation(creedHash?: string | null): string;
/**
 * Get all version information as an object.
 *
 * @returns Object containing all version constants
 */
export declare function getVersionInfo(): {
    creedVersion: string;
    mcpServerVersion: string;
    mcpProtocolVersion: string;
    schemaVersion: number;
};
