// Node 18+ has native fetch, which is our minimum requirement.
// Delegate dynamically to globalThis.fetch so test-time global.fetch mocks apply cleanly.
export const fetch = (
  ...args: Parameters<typeof globalThis.fetch>
): ReturnType<typeof globalThis.fetch> => globalThis.fetch(...args);
