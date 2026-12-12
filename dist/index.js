"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const app_1 = __importDefault(require("./app"));
const config_1 = require("./config");
const socket_io_1 = require("socket.io");
const socket_1 = require("./socket");
const storageService_1 = require("./services/storageService");
const port = config_1.config.port;
const server = http_1.default.createServer(app_1.default);
const io = new socket_io_1.Server(server, {
    cors: {
        origin: config_1.config.socketAllowedOrigins,
        methods: ["GET", "POST"],
    },
    allowRequest: (request, callback) => {
        const origin = request.headers.origin;
        callback(null, (0, socket_1.isAllowedSocketOrigin)(origin, config_1.config.socketAllowedOrigins, config_1.config.environment === "production"));
    },
});
// Attach io to app for use in route handlers
app_1.default.io = io;
(0, socket_1.configureTripSockets)(io);
async function startServer() {
    try {
        await storageService_1.storageService.cleanupStaleTemporaryFiles(24 * 60 * 60 * 1000);
    }
    catch (error) {
        console.error("[Startup] Failed to clean stale inspection uploads; refusing to start.", error);
        process.exitCode = 1;
        return;
    }
    server.listen(port, () => {
        console.log(`CarGo Kenya backend is running on http://localhost:${port}`);
    });
}
void startServer();
