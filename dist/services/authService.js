"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isPublicRegistrationRole = isPublicRegistrationRole;
exports.hashPassword = hashPassword;
exports.comparePassword = comparePassword;
exports.registerUser = registerUser;
exports.deleteUserAccount = deleteUserAccount;
exports.requestPasswordReset = requestPasswordReset;
exports.resetUserPassword = resetUserPassword;
exports.createJwtToken = createJwtToken;
exports.verifyJwtToken = verifyJwtToken;
const bcrypt_1 = __importDefault(require("bcrypt"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const node_crypto_1 = require("node:crypto");
const db_1 = require("../db");
const client_1 = require("@prisma/client");
const config_1 = require("../config");
const AppError_1 = require("../errors/AppError");
const authValidation_1 = require("../authValidation");
const authAuditService_1 = require("./authAuditService");
const emailService_1 = require("./emailService");
const SALT_ROUNDS = 12;
const PUBLIC_REGISTRATION_ROLES = new Set(["CUSTOMER", "DRIVER"]);
function isPublicRegistrationRole(role) {
    return typeof role === "string" && PUBLIC_REGISTRATION_ROLES.has(role);
}
async function hashPassword(password) {
    return bcrypt_1.default.hash(password, SALT_ROUNDS);
}
async function comparePassword(password, hash) {
    return bcrypt_1.default.compare(password, hash);
}
async function registerUser(email, password, fullName, role, acceptedTerms, requestContext, phoneNumber) {
    if (acceptedTerms !== true) {
        throw new AppError_1.AppError("You must accept the Privacy Policy to register", 400);
    }
    if (!isPublicRegistrationRole(role)) {
        throw new AppError_1.AppError("Invalid role for public registration", 400);
    }
    const validatedInput = (0, authValidation_1.validateRegistrationInput)(email, password, fullName);
    const validatedPhoneNumber = role === client_1.UserRole.DRIVER
        ? (0, authValidation_1.normalizeKenyanPhoneNumber)(phoneNumber)
        : undefined;
    const existing = await db_1.prisma.user.findUnique({ where: { email: validatedInput.email } });
    if (existing) {
        (0, authAuditService_1.logAuthAuditEventBestEffort)({
            action: "REGISTRATION_FAILED",
            actorId: null,
            emailAttempted: validatedInput.email,
            reason: "EMAIL_ALREADY_IN_USE",
            requestContext,
        });
        throw new Error("Email already in use");
    }
    const passwordHash = await hashPassword(validatedInput.password);
    const consentGivenAt = new Date();
    const createdUser = await db_1.prisma.$transaction(async (tx) => {
        const createdUser = await tx.user.create({
            data: {
                email: validatedInput.email,
                passwordHash,
                fullName: validatedInput.fullName,
                phoneNumber: validatedPhoneNumber,
                role,
                consentGivenAt,
                consentVersion: "v1.0",
            },
        });
        if (role === client_1.UserRole.DRIVER) {
            await tx.driver.create({
                data: {
                    userId: createdUser.id,
                    verified: false,
                    verificationStatus: client_1.DriverVerificationStatus.PENDING,
                },
            });
        }
        await (0, authAuditService_1.createAuthAuditEvent)({
            action: "REGISTRATION_SUCCESS",
            actorId: createdUser.id,
            emailAttempted: validatedInput.email,
            requestContext,
            tx,
        });
        return createdUser;
    });
    await (0, emailService_1.sendWelcomeEmail)(createdUser.email, createdUser.fullName ?? "there");
    return createdUser;
}
async function deleteUserAccount(userId) {
    const passwordHash = await hashPassword((0, node_crypto_1.randomBytes)(32).toString("hex"));
    const result = await db_1.prisma.user.updateMany({
        where: { id: userId, deletedAt: null },
        data: {
            deletedAt: new Date(),
            email: `deleted_${userId}@cargoke.com`,
            fullName: "Deleted User",
            passwordHash,
            accountStatus: client_1.AccountStatus.DEACTIVATED,
        },
    });
    if (result.count !== 1) {
        throw new AppError_1.AppError("User not found or already deleted", 404);
    }
}
async function requestPasswordReset(email) {
    const normalizedEmail = (0, authValidation_1.validateEmailInput)(email);
    const user = await db_1.prisma.user.findFirst({
        where: {
            email: normalizedEmail,
            accountStatus: client_1.AccountStatus.ACTIVE,
            deletedAt: null,
        },
        select: { id: true },
    });
    if (!user)
        return;
    const rawToken = (0, node_crypto_1.randomBytes)(32).toString("hex");
    const resetToken = (0, node_crypto_1.createHash)("sha256").update(rawToken).digest("hex");
    const resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000);
    await db_1.prisma.user.update({
        where: { id: user.id },
        data: { resetToken, resetTokenExpiry },
    });
    if (process.env.NODE_ENV === "development") {
        console.info("[Password reset] Development reset token:", rawToken);
    }
}
async function resetUserPassword(token, newPassword) {
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) {
        throw new AppError_1.AppError("Invalid or expired reset token", 400);
    }
    const password = (0, authValidation_1.validateNewPasswordInput)(newPassword);
    const resetToken = (0, node_crypto_1.createHash)("sha256").update(token).digest("hex");
    const now = new Date();
    const user = await db_1.prisma.user.findFirst({
        where: {
            resetToken,
            resetTokenExpiry: { gt: now },
            accountStatus: client_1.AccountStatus.ACTIVE,
            deletedAt: null,
        },
        select: { id: true },
    });
    if (!user) {
        throw new AppError_1.AppError("Invalid or expired reset token", 400);
    }
    const passwordHash = await hashPassword(password);
    const consumed = await db_1.prisma.user.updateMany({
        where: {
            id: user.id,
            resetToken,
            resetTokenExpiry: { gt: now },
            accountStatus: client_1.AccountStatus.ACTIVE,
            deletedAt: null,
        },
        data: {
            passwordHash,
            resetToken: null,
            resetTokenExpiry: null,
        },
    });
    if (consumed.count !== 1) {
        throw new AppError_1.AppError("Invalid or expired reset token", 400);
    }
}
function createJwtToken(payload) {
    return jsonwebtoken_1.default.sign(payload, config_1.config.jwtSecret, { expiresIn: "8h" });
}
function verifyJwtToken(token) {
    return jsonwebtoken_1.default.verify(token, config_1.config.jwtSecret);
}
