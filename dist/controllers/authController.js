"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.register = register;
exports.login = login;
exports.forgotPassword = forgotPassword;
exports.resetPassword = resetPassword;
exports.me = me;
exports.deleteMe = deleteMe;
exports.adminCheck = adminCheck;
const authService_1 = require("../services/authService");
const userService_1 = require("../services/userService");
const AppError_1 = require("../errors/AppError");
const authValidation_1 = require("../authValidation");
const authAuditService_1 = require("../services/authAuditService");
function getAuthAuditContext(req) {
    return {
        ipAddress: req.ip ?? null,
        userAgent: req.get("user-agent")?.slice(0, 512) ?? null,
    };
}
async function register(req, res, next) {
    try {
        const { email, password, fullName, phoneNumber, role, acceptedTerms } = req.body;
        if (!email || !password || !role) {
            throw new AppError_1.AppError("Missing required registration fields", 400);
        }
        if (!(0, authService_1.isPublicRegistrationRole)(role)) {
            throw new AppError_1.AppError("Invalid role for public registration", 400);
        }
        const user = await (0, authService_1.registerUser)(email, password, fullName, role, acceptedTerms, getAuthAuditContext(req), phoneNumber);
        res.status(201).json({ data: (0, userService_1.sanitizeUser)(user) });
    }
    catch (error) {
        if (error instanceof Error && error.message === "Email already in use") {
            return next(new AppError_1.AppError(error.message, 409));
        }
        next(error);
    }
}
async function login(req, res, next) {
    try {
        const { email, password } = req.body;
        if (!email || !password) {
            throw new AppError_1.AppError("Email and password are required", 400);
        }
        const validatedInput = (0, authValidation_1.validateLoginInput)(email, password);
        const requestContext = getAuthAuditContext(req);
        const user = await (0, userService_1.findUserByEmail)(validatedInput.email);
        if (!user) {
            (0, authAuditService_1.logAuthAuditEventBestEffort)({
                action: "LOGIN_FAILED",
                actorId: null,
                emailAttempted: validatedInput.email,
                reason: "INVALID_CREDENTIALS",
                requestContext,
            });
            throw new AppError_1.AppError("Invalid credentials", 401);
        }
        const valid = await (0, authService_1.comparePassword)(validatedInput.password, user.passwordHash);
        if (!valid) {
            (0, authAuditService_1.logAuthAuditEventBestEffort)({
                action: "LOGIN_FAILED",
                actorId: null,
                emailAttempted: validatedInput.email,
                reason: "INVALID_CREDENTIALS",
                requestContext,
            });
            throw new AppError_1.AppError("Invalid credentials", 401);
        }
        const token = (0, authService_1.createJwtToken)({ userId: user.id, role: user.role });
        (0, authAuditService_1.logAuthAuditEventBestEffort)({
            action: "LOGIN_SUCCESS",
            actorId: user.id,
            emailAttempted: validatedInput.email,
            requestContext,
        });
        res.status(200).json({ data: { token, user: (0, userService_1.sanitizeUser)(user) } });
    }
    catch (error) {
        next(error);
    }
}
async function forgotPassword(req, res, next) {
    try {
        await (0, authService_1.requestPasswordReset)(req.body?.email);
        res.status(200).json({
            data: {
                message: "If an account exists for this email, password reset instructions will be sent.",
            },
        });
    }
    catch (error) {
        next(error);
    }
}
async function resetPassword(req, res, next) {
    try {
        await (0, authService_1.resetUserPassword)(req.body?.token, req.body?.newPassword);
        res.status(200).json({ data: { message: "Password reset successfully." } });
    }
    catch (error) {
        next(error);
    }
}
async function me(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const user = await (0, userService_1.findUserById)(req.user.userId);
        if (!user) {
            throw new AppError_1.AppError("User not found", 404);
        }
        res.status(200).json({ data: (0, userService_1.sanitizeUser)(user) });
    }
    catch (error) {
        next(error);
    }
}
async function deleteMe(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        await (0, authService_1.deleteUserAccount)(req.user.userId);
        res.status(204).end();
    }
    catch (error) {
        next(error);
    }
}
async function adminCheck(req, res, next) {
    try {
        res.status(200).json({ data: { message: "admin access granted" } });
    }
    catch (error) {
        next(error);
    }
}
