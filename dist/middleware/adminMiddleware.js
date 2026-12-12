"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADMIN_CAPABILITIES = void 0;
exports.requireAdminCapability = requireAdminCapability;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
exports.ADMIN_CAPABILITIES = {
    USER_MANAGEMENT: "USER_MANAGEMENT",
    DRIVER_VERIFICATION: "DRIVER_VERIFICATION",
    TRIP_OVERSIGHT: "TRIP_OVERSIGHT",
    PAYMENT_OVERSIGHT: "PAYMENT_OVERSIGHT",
    WALLET_OVERSIGHT: "WALLET_OVERSIGHT",
    DISPUTE_MANAGEMENT: "DISPUTE_MANAGEMENT",
    CONFIGURATION_MANAGEMENT: "CONFIGURATION_MANAGEMENT",
    AUDIT_LOG_ACCESS: "AUDIT_LOG_ACCESS",
};
function requireAdminCapability(capability) {
    return async (req, res, next) => {
        if (!req.user) {
            return next(new AppError_1.AppError("Missing authorization token", 401));
        }
        const user = await db_1.prisma.user.findUnique({ where: { id: req.user.userId } });
        if (!user) {
            return next(new AppError_1.AppError("User not found", 404));
        }
        if (user.role !== client_1.UserRole.ADMIN) {
            return next(new AppError_1.AppError("Forbidden", 403));
        }
        if (user.accountStatus !== client_1.AccountStatus.ACTIVE) {
            return next(new AppError_1.AppError("Admin account is not active", 403));
        }
        if (!Object.values(exports.ADMIN_CAPABILITIES).includes(capability)) {
            return next(new AppError_1.AppError("Unsupported admin capability", 400));
        }
        return next();
    };
}
