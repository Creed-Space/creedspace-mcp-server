/**
 * Returns true when `host` binds only the loopback interface. Unknown,
 * empty, or undefined hosts are treated as NON-loopback (fail closed) so a
 * misconfiguration cannot silently expose an unauthenticated endpoint.
 * Note: all-interface binds (`0.0.0.0`, `::`) are deliberately NOT loopback.
 */
export declare function isLoopbackHost(host: string | undefined): boolean;
