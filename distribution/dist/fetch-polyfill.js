"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetch = void 0;
// Node 18+ has native fetch, which is our minimum requirement
exports.fetch = globalThis.fetch;
