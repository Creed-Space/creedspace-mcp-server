"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isLoopbackHost = isLoopbackHost;
/**
 * Hostnames/addresses that bind only the local loopback interface. Binding to
 * one of these keeps the server unreachable from other machines, so running
 * without an API key is acceptable for local development.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
/**
 * Returns true when `host` binds only the loopback interface. Unknown,
 * empty, or undefined hosts are treated as NON-loopback (fail closed) so a
 * misconfiguration cannot silently expose an unauthenticated endpoint.
 * Note: all-interface binds (`0.0.0.0`, `::`) are deliberately NOT loopback.
 */
function isLoopbackHost(host) {
    return LOOPBACK_HOSTS.has((host ?? '').trim().toLowerCase());
}
