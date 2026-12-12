"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.listTripsController = listTripsController;
exports.getTripController = getTripController;
exports.transitionTripController = transitionTripController;
exports.decideTripCancellationController = decideTripCancellationController;
exports.confirmTripCompletionController = confirmTripCompletionController;
const tripService_1 = require("../services/tripService");
const completionService_1 = require("../services/completionService");
const cancellationService_1 = require("../services/cancellationService");
const AppError_1 = require("../errors/AppError");
async function listTripsController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const trips = await (0, tripService_1.listTrips)(req.user);
        res.status(200).json({ data: trips });
    }
    catch (error) {
        next(error);
    }
}
async function getTripController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const trip = await (0, tripService_1.getTripById)(req.params.tripId, req.user);
        res.status(200).json({ data: trip });
    }
    catch (error) {
        next(error);
    }
}
async function transitionTripController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const { action } = req.body;
        const updatedTrip = await (0, tripService_1.transitionTripStatus)(req.params.tripId, action, req.user, req.body);
        if (action === "cancelTrip") {
            const cancellation = await (0, cancellationService_1.getPendingCancellation)(req.params.tripId);
            res.status(200).json({
                data: updatedTrip,
                cancellation,
                allowedActions: (0, tripService_1.getAllowedTripTransitionActions)(),
            });
            return;
        }
        res.status(200).json({ data: updatedTrip, allowedActions: (0, tripService_1.getAllowedTripTransitionActions)() });
    }
    catch (error) {
        next(error);
    }
}
async function decideTripCancellationController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const cancellation = await (0, cancellationService_1.decideTripCancellation)(req.params.tripId, req.body, req.user);
        res.status(200).json({ data: cancellation });
    }
    catch (error) {
        next(error);
    }
}
async function confirmTripCompletionController(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const trip = await (0, completionService_1.confirmTripCompletion)(req.params.tripId, req.user);
        res.status(200).json({ data: trip });
    }
    catch (error) {
        next(error);
    }
}
