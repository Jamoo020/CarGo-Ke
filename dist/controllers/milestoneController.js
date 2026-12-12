"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createTripMilestoneController = createTripMilestoneController;
exports.listTripMilestonesController = listTripMilestonesController;
const AppError_1 = require("../errors/AppError");
const milestoneService_1 = require("../services/milestoneService");
const socket_1 = require("../socket");
async function createTripMilestoneController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const io = req.app.io;
        const ioEmit = io
            ? (room, event, data) => (0, socket_1.emitToAuthorizedTripRoom)(io, room.slice("trip:".length), event, data)
            : undefined;
        const milestone = await (0, milestoneService_1.createTripMilestone)(req.params.tripId, req.body, req.user, ioEmit);
        res.status(201).json({ data: milestone });
    }
    catch (error) {
        next(error);
    }
}
async function listTripMilestonesController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const milestones = await (0, milestoneService_1.listTripMilestones)(req.params.tripId, req.user);
        res.status(200).json({ data: milestones });
    }
    catch (error) {
        next(error);
    }
}
