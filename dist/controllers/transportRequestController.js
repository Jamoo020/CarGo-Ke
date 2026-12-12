"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createRequest = createRequest;
exports.listRequests = listRequests;
exports.getRequest = getRequest;
exports.cancelRequest = cancelRequest;
const transportRequestService_1 = require("../services/transportRequestService");
const AppError_1 = require("../errors/AppError");
async function createRequest(req, res, next) {
    try {
        const { customerId, origin, destination, pickupAddress, pickupLatitude, pickupLongitude, destinationAddress, destinationLatitude, destinationLongitude, distanceMeters, estimatedDurationSeconds, routePolyline, vehicleDetailId, make, model, year, registrationNumber, color, engineCC, vehicleType, capacity, travelDateTime, notes, } = req.body;
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const request = await (0, transportRequestService_1.createTransportRequest)({
            customerId, origin, destination, pickupAddress, pickupLatitude, pickupLongitude,
            destinationAddress, destinationLatitude, destinationLongitude, distanceMeters,
            estimatedDurationSeconds, routePolyline, vehicleDetailId, make, model, year,
            registrationNumber, color, engineCC, vehicleType, capacity, travelDateTime, notes,
        }, req.user);
        res.status(201).json({ data: request });
    }
    catch (error) {
        next(error);
    }
}
async function listRequests(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const requests = await (0, transportRequestService_1.listTransportRequests)(req.user);
        res.status(200).json({ data: requests });
    }
    catch (error) {
        next(error);
    }
}
async function getRequest(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const request = await (0, transportRequestService_1.getTransportRequestById)(req.params.id, req.user);
        res.status(200).json({ data: request });
    }
    catch (error) {
        next(error);
    }
}
async function cancelRequest(req, res, next) {
    try {
        if (!req.user) {
            throw new AppError_1.AppError("Unauthorized", 401);
        }
        const request = await (0, transportRequestService_1.cancelTransportRequest)(req.params.id, req.user);
        res.status(200).json({ data: request });
    }
    catch (error) {
        next(error);
    }
}
