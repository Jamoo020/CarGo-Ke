"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PAYMENT_WEBHOOK_SIGNATURE_HEADER = void 0;
exports.verifyPaymentWebhookSignature = verifyPaymentWebhookSignature;
exports.mapProviderPaymentStatus = mapProviderPaymentStatus;
exports.getPaymentWebhookPayloadRaw = getPaymentWebhookPayloadRaw;
const crypto_1 = __importDefault(require("crypto"));
const config_1 = require("../config");
const AppError_1 = require("../errors/AppError");
exports.PAYMENT_WEBHOOK_SIGNATURE_HEADER = "x-payment-signature";
function verifyPaymentWebhookSignature(signature, rawBody) {
    const secret = (0, config_1.getPaymentWebhookSecret)();
    if (!secret) {
        throw new AppError_1.AppError("Payment webhook verification is not configured", 503);
    }
    if (!rawBody) {
        throw new AppError_1.AppError("Missing webhook payload", 400);
    }
    if (!signature) {
        throw new AppError_1.AppError("Missing payment webhook signature", 401);
    }
    const expectedSignature = crypto_1.default.createHmac("sha256", secret).update(rawBody).digest("hex");
    const bufferSignature = Buffer.from(signature, "utf8");
    const bufferExpected = Buffer.from(expectedSignature, "utf8");
    if (bufferSignature.length !== bufferExpected.length) {
        throw new AppError_1.AppError("Invalid payment webhook signature", 401);
    }
    const signatureView = new DataView(bufferSignature.buffer, bufferSignature.byteOffset, bufferSignature.byteLength);
    const expectedView = new DataView(bufferExpected.buffer, bufferExpected.byteOffset, bufferExpected.byteLength);
    if (!crypto_1.default.timingSafeEqual(signatureView, expectedView)) {
        throw new AppError_1.AppError("Invalid payment webhook signature", 401);
    }
}
function mapProviderPaymentStatus(status) {
    const normalized = status.trim().toLowerCase();
    const confirmedValues = new Set(["confirmed", "paid", "success", "completed", "succeeded"]);
    const failedValues = new Set(["failed", "failure", "rejected", "declined", "cancelled", "canceled", "error"]);
    if (confirmedValues.has(normalized)) {
        return "CONFIRMED";
    }
    if (failedValues.has(normalized)) {
        return "FAILED";
    }
    return null;
}
function getPaymentWebhookPayloadRaw(body) {
    if (typeof body === "string") {
        return body;
    }
    return JSON.stringify(body);
}
