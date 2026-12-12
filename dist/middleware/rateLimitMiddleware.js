"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.withdrawalRateLimiter = exports.paymentWebhookRateLimiter = exports.paymentInitiationRateLimiter = exports.resetPasswordRateLimiter = exports.forgotPasswordRateLimiter = exports.registrationRateLimiter = exports.loginRateLimiter = void 0;
const express_rate_limit_1 = require("express-rate-limit");
function createRateLimiter(windowMs, limit, error) {
    return (0, express_rate_limit_1.rateLimit)({
        windowMs,
        limit,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error },
    });
}
exports.loginRateLimiter = createRateLimiter(15 * 60 * 1000, 10, "Too many login attempts. Please try again later.");
exports.registrationRateLimiter = createRateLimiter(60 * 60 * 1000, 5, "Too many registration attempts. Please try again later.");
exports.forgotPasswordRateLimiter = createRateLimiter(60 * 60 * 1000, 5, "Too many password reset requests. Please try again later.");
exports.resetPasswordRateLimiter = createRateLimiter(60 * 60 * 1000, 5, "Too many password reset attempts. Please try again later.");
exports.paymentInitiationRateLimiter = createRateLimiter(15 * 60 * 1000, 10, "Too many payment attempts. Please try again later.");
exports.paymentWebhookRateLimiter = createRateLimiter(15 * 60 * 1000, 120, "Too many payment webhook requests. Please retry later.");
exports.withdrawalRateLimiter = createRateLimiter(60 * 60 * 1000, 5, "Too many withdrawal requests. Please try again later.");
