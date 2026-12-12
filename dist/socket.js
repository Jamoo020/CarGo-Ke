"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isAllowedSocketOrigin = isAllowedSocketOrigin;
exports.disconnectUserSockets = disconnectUserSockets;
exports.emitToAuthorizedTripRoom = emitToAuthorizedTripRoom;
exports.configureTripSockets = configureTripSockets;
const client_1 = require("@prisma/client");
const db_1 = require("./db");
const AppError_1 = require("./errors/AppError");
const authService_1 = require("./services/authService");
const adminService_1 = require("./services/adminService");
const authorizationService_1 = require("./services/authorizationService");
const TRIP_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
function isAllowedSocketOrigin(origin, allowedOrigins, requireOrigin = false) {
    if (origin === undefined) {
        return !requireOrigin;
    }
    return allowedOrigins.includes(origin);
}
function disconnectUserSockets(io, userId) {
    io.in(`user:${userId}`).disconnectSockets(true);
}
function isUserRole(role) {
    return typeof role === "string" && Object.values(client_1.UserRole).includes(role);
}
async function refreshActiveSocketUser(socket) {
    const identity = (socket.data.user ?? socket.data.authenticatedUser);
    if (!identity || typeof identity.userId !== "string" || !identity.userId) {
        throw new AppError_1.AppError("Unauthorized", 401);
    }
    try {
        const user = await db_1.prisma.user.findUnique({
            where: { id: identity.userId },
            select: { id: true, role: true, accountStatus: true },
        });
        if (!user || user.accountStatus !== client_1.AccountStatus.ACTIVE || !isUserRole(user.role)) {
            socket.disconnect(true);
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const currentIdentity = { userId: user.id, role: user.role };
        socket.data.user = currentIdentity;
        delete socket.data.authenticatedUser;
        return currentIdentity;
    }
    catch (error) {
        socket.disconnect(true);
        if (error instanceof AppError_1.AppError) {
            throw error;
        }
        throw new AppError_1.AppError("Unauthorized", 401);
    }
}
async function emitToAuthorizedTripRoom(io, tripId, event, data) {
    const sockets = await io.in(`trip:${tripId}`).fetchSockets();
    await Promise.all(sockets.map(async (socket) => {
        try {
            const user = await refreshActiveSocketUser(socket);
            await (0, authorizationService_1.verifyTripParticipation)(tripId, user);
            if (user.role === client_1.UserRole.ADMIN) {
                await (0, adminService_1.assertAdminCapability)(user, "TRIP_OVERSIGHT");
            }
            socket.emit(event, data);
        }
        catch {
            socket.disconnect(true);
        }
    }));
}
function getSocketToken(socket) {
    const authToken = socket.handshake.auth?.token;
    if (typeof authToken === "string" && authToken.trim()) {
        return authToken;
    }
    const authorization = socket.handshake.headers.authorization;
    if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
        return authorization.slice("Bearer ".length);
    }
    return undefined;
}
function configureTripSockets(io) {
    io.use(async (socket, next) => {
        const token = getSocketToken(socket);
        if (!token) {
            next(new Error("Unauthorized"));
            return;
        }
        try {
            const tokenUser = (0, authService_1.verifyJwtToken)(token);
            if (!tokenUser.userId || !isUserRole(tokenUser.role)) {
                next(new Error("Unauthorized"));
                return;
            }
            socket.data.authenticatedUser = tokenUser;
            const user = await refreshActiveSocketUser(socket);
            await socket.join(`user:${user.userId}`);
            next();
        }
        catch {
            next(new Error("Unauthorized"));
        }
    });
    io.on("connection", (socket) => {
        socket.use(async (_packet, next) => {
            try {
                await refreshActiveSocketUser(socket);
                next();
            }
            catch {
                next(new Error("Unauthorized"));
            }
        });
        socket.on("subscribe_trip", async (tripId, acknowledge) => {
            try {
                if (typeof tripId !== "string" || !TRIP_ID_PATTERN.test(tripId)) {
                    throw new AppError_1.AppError("Invalid trip ID", 400);
                }
                const user = await refreshActiveSocketUser(socket);
                await (0, authorizationService_1.verifyTripParticipation)(tripId, user);
                if (user.role === client_1.UserRole.ADMIN) {
                    await (0, adminService_1.assertAdminCapability)(user, "TRIP_OVERSIGHT");
                }
                await socket.join(`trip:${tripId}`);
                acknowledge?.({ ok: true });
            }
            catch (error) {
                if (!(error instanceof AppError_1.AppError)) {
                    console.error("[Socket.IO] Trip subscription authorization failed");
                }
                acknowledge?.({ ok: false, error: "Trip subscription denied" });
            }
        });
        socket.on("unsubscribe_trip", async (tripId) => {
            if (typeof tripId !== "string" || !TRIP_ID_PATTERN.test(tripId)) {
                return;
            }
            await socket.leave(`trip:${tripId}`);
        });
    });
}
