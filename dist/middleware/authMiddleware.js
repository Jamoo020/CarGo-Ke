"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.authenticate = authenticate;
exports.authorize = authorize;
const authService_1 = require("../services/authService");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const db_1 = require("../db");
function authenticate(req, res, next) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
        return next(new AppError_1.AppError("Missing authorization token", 401));
    }
    const token = authHeader.replace("Bearer ", "");
    let payload;
    try {
        payload = (0, authService_1.verifyJwtToken)(token);
    }
    catch {
        return next(new AppError_1.AppError("Invalid or expired token", 401));
    }
    if (typeof payload.userId !== "string" || !payload.userId) {
        return next(new AppError_1.AppError("Invalid or expired token", 401));
    }
    db_1.prisma.user
        .findUnique({
        where: { id: payload.userId },
        select: { id: true, role: true, accountStatus: true },
    })
        .then((user) => {
        if (!user || user.accountStatus !== client_1.AccountStatus.ACTIVE) {
            return next(new AppError_1.AppError("Invalid or expired token", 401));
        }
        req.user = { userId: user.id, role: user.role };
        return next();
    })
        .catch(next);
}
function authorize(allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return next(new AppError_1.AppError("Unauthorized", 401));
        }
        if (!allowedRoles.includes(req.user.role)) {
            return next(new AppError_1.AppError("Forbidden", 403));
        }
        next();
    };
}
