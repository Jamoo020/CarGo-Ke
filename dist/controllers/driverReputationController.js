"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDriverReputationController = getDriverReputationController;
const AppError_1 = require("../errors/AppError");
const driverReputationService_1 = require("../services/driverReputationService");
async function getDriverReputationController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const data = await (0, driverReputationService_1.getDriverReputation)(req.params.driverId);
        res.status(200).json({ data });
    }
    catch (error) {
        next(error);
    }
}
