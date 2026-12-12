"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createPayment = createPayment;
exports.confirmPayment = confirmPayment;
exports.simulateMockPaymentSuccess = simulateMockPaymentSuccess;
exports.mpesaPaymentCallback = mpesaPaymentCallback;
exports.mpesaB2cResultCallback = mpesaB2cResultCallback;
exports.mpesaB2cTimeoutCallback = mpesaB2cTimeoutCallback;
exports.paymentWebhook = paymentWebhook;
exports.getPaymentById = getPaymentById;
exports.getPaymentForTrip = getPaymentForTrip;
const paymentService_1 = require("../services/paymentService");
const mpesaRefundService_1 = require("../services/mpesaRefundService");
const AppError_1 = require("../errors/AppError");
const paymentProvider_1 = require("../services/paymentProvider");
async function createPayment(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { tripId } = req.params;
        const payerPhone = req.body?.payerPhone;
        if (typeof payerPhone !== "string" || !payerPhone.trim()) {
            throw new AppError_1.AppError("payerPhone is required", 400);
        }
        const result = await (0, paymentService_1.createTripPayment)(tripId, req.user, { payerPhone });
        res.status(201).json({ data: result });
    }
    catch (error) {
        next(error);
    }
}
async function confirmPayment(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { providerReference, providerCallbackReference } = req.body;
        const { paymentId } = req.params;
        const payment = await (0, paymentService_1.confirmTripPayment)(paymentId, { providerReference, providerCallbackReference }, req.user);
        res.status(200).json({ data: payment });
    }
    catch (error) {
        next(error);
    }
}
async function simulateMockPaymentSuccess(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const payment = await (0, paymentService_1.simulateMockMpesaSuccess)(req.params.paymentId, req.user);
        res.status(200).json({ data: payment });
    }
    catch (error) {
        next(error);
    }
}
async function mpesaPaymentCallback(req, res, next) {
    try {
        const stkCallback = req.body?.Body?.stkCallback;
        if (!stkCallback || typeof stkCallback !== "object" || Array.isArray(stkCallback)) {
            throw new AppError_1.AppError("Invalid M-Pesa callback payload", 400);
        }
        await (0, paymentService_1.handleMpesaCallback)(stkCallback);
        res.status(200).json({ ResultCode: 0, ResultDesc: "Callback accepted" });
    }
    catch (error) {
        next(error);
    }
}
async function mpesaB2cResultCallback(req, res, next) {
    try {
        await (0, mpesaRefundService_1.handleB2cResult)(req.body);
        res.status(200).json({ ResultCode: 0, ResultDesc: "Callback accepted" });
    }
    catch (error) {
        next(error);
    }
}
async function mpesaB2cTimeoutCallback(req, res, next) {
    try {
        await (0, mpesaRefundService_1.handleB2cTimeout)(req.body);
        res.status(200).json({ ResultCode: 0, ResultDesc: "Callback accepted" });
    }
    catch (error) {
        next(error);
    }
}
async function paymentWebhook(req, res, next) {
    try {
        const signature = req.header(paymentProvider_1.PAYMENT_WEBHOOK_SIGNATURE_HEADER) ?? undefined;
        if (typeof req.rawBody !== "string" || !req.rawBody) {
            throw new AppError_1.AppError("Missing webhook payload", 400);
        }
        const rawBody = (0, paymentProvider_1.getPaymentWebhookPayloadRaw)(req.rawBody);
        (0, paymentProvider_1.verifyPaymentWebhookSignature)(signature, rawBody);
        const payment = await (0, paymentService_1.processProviderPaymentCallback)(req.body);
        res.status(200).json({ data: payment });
    }
    catch (error) {
        next(error);
    }
}
async function getPaymentById(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { paymentId } = req.params;
        const payment = await (0, paymentService_1.getPayment)(paymentId, req.user);
        res.status(200).json({ data: payment });
    }
    catch (error) {
        next(error);
    }
}
async function getPaymentForTrip(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { tripId } = req.params;
        const payment = await (0, paymentService_1.getTripPayment)(tripId, req.user);
        res.status(200).json({ data: payment });
    }
    catch (error) {
        next(error);
    }
}
