import http from "http";
import app from "./app";
import { config } from "./config";
import { Server as SocketIOServer } from "socket.io";
import { configureTripSockets, isAllowedSocketOrigin } from "./socket";
import { storageService } from "./services/storageService";

const port = config.port;
const server = http.createServer(app);

const io = new SocketIOServer(server, {
  cors: {
    origin: config.socketAllowedOrigins,
    methods: ["GET", "POST"],
  },
  allowRequest: (request, callback) => {
    const origin = request.headers.origin;
    callback(
      null,
      isAllowedSocketOrigin(origin, config.socketAllowedOrigins, config.environment === "production"),
    );
  },
});

// Attach io to app for use in route handlers
(app as any).io = io;

configureTripSockets(io);

async function startServer(): Promise<void> {
  try {
    await storageService.cleanupStaleTemporaryFiles(24 * 60 * 60 * 1000);
  } catch (error) {
    console.error("[Startup] Failed to clean stale inspection uploads; refusing to start.", error);
    process.exitCode = 1;
    return;
  }

  server.listen(port, () => {
    console.log(`CarGo Kenya backend is running on http://localhost:${port}`);
  });
}

void startServer();
