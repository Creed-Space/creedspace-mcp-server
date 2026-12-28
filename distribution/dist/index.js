"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.CREEDSPACE_TOOLS = exports.CreedSpaceClient = exports.CreedSpaceMCPServer = void 0;
exports.startCreedSpaceServer = startCreedSpaceServer;
// Main export file for programmatic usage
var server_js_1 = require("./server.js");
Object.defineProperty(exports, "CreedSpaceMCPServer", { enumerable: true, get: function () { return server_js_1.CreedSpaceMCPServer; } });
var api_client_js_1 = require("./api-client.js");
Object.defineProperty(exports, "CreedSpaceClient", { enumerable: true, get: function () { return api_client_js_1.CreedSpaceClient; } });
var tools_js_1 = require("./tools.js");
Object.defineProperty(exports, "CREEDSPACE_TOOLS", { enumerable: true, get: function () { return tools_js_1.CREEDSPACE_TOOLS; } });
__exportStar(require("./types.js"), exports);
__exportStar(require("./version.js"), exports);
__exportStar(require("./validation.js"), exports);
// Transport exports
__exportStar(require("./transports/index.js"), exports);
// Quick start function for easy integration
async function startCreedSpaceServer(options) {
    const { CreedSpaceMCPServer } = await Promise.resolve().then(() => __importStar(require('./server.js')));
    const server = new CreedSpaceMCPServer({
        ...options,
        http: options?.transport === 'http' ? {
            port: options.port ?? 3100,
            host: options.host ?? 'localhost',
            cors: false,
        } : undefined,
    });
    await server.start();
}
