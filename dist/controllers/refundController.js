"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRefundController = createRefundController;
const refundService_1 = require("../services/refundService");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
async function createRefundController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { tripId } = req.params;
        const { amount, reason } = req.body;
        const refund = await (0, refundService_1.createRefund)(tripId, { amount, reason }, req.user);
        res.status(refund.status === client_1.RefundStatus.PENDING ? 202 : 201).json({ data: refund });
    }
    catch (error) {
        next(error);
    }
}
