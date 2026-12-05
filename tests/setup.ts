// Test setup file

// Set test environment
process.env.NODE_ENV = 'test';
// Keep test defaults deterministic and prevent inherited credentials being used.
delete process.env.CREEDSPACE_API_URL;
delete process.env.CREEDSPACE_API_KEY;
process.env.DO_NOT_TRACK = '1'; // Disable analytics in tests

// Global test timeout
jest.setTimeout(10000);
