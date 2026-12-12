"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getWalletForTrip = getWalletForTrip;
exports.releaseDriverFundsController = releaseDriverFundsController;
const walletService_1 = __importDefault(require("../services/walletService"));
const AppError_1 = require("../errors/AppError");
async function getWalletForTrip(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const { tripId } = req.params;
        const wallet = await walletService_1.default.getTripWallet(tripId, req.user);
        res.status(200).json({ data: wallet });
    }
    catch (error) {
        next(error);
    }
}
async function releaseDriverFundsController(req, res, next) {
    try {
        if (!req.user)
            throw new AppError_1.AppError("Unauthorized", 401);
        const { tripId } = req.params;
        const result = await walletService_1.default.releaseDriverFunds(tripId, req.user);
        res.status(200).json({ data: result });
    }
    catch (error) {
        next(error);
    }
}
exports.default = { getWalletForTrip, releaseDriverFundsController };
