"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createGpsLocationController = createGpsLocationController;
exports.listGpsLocationsController = listGpsLocationsController;
exports.getLastGpsLocationController = getLastGpsLocationController;
const AppError_1 = require("../errors/AppError");
const gpsService_1 = require("../services/gpsService");
const socket_1 = require("../socket");
async function createGpsLocationController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const io = req.app.io;
        const ioEmit = io
            ? (room, event, data) => (0, socket_1.emitToAuthorizedTripRoom)(io, room.slice("trip:".length), event, data)
            : undefined;
        const location = await (0, gpsService_1.createTripGpsLocation)(req.params.tripId, req.body, req.user, ioEmit);
        res.status(201).json({ data: location });
    }
    catch (error) {
        next(error);
    }
}
async function listGpsLocationsController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const locations = await (0, gpsService_1.listTripGpsLocations)(req.params.tripId, req.user);
        res.status(200).json({ data: locations });
    }
    catch (error) {
        next(error);
    }
}
async function getLastGpsLocationController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const location = await (0, gpsService_1.getLastTripGpsLocation)(req.params.tripId, req.user);
        res.status(200).json({ data: location });
    }
    catch (error) {
        next(error);
    }
}
