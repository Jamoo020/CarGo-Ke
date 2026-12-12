"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateRegistration = validateRegistration;
exports.validateLogin = validateLogin;
exports.validateTransportRequestCreation = validateTransportRequestCreation;
exports.validateCreateDriverQuote = validateCreateDriverQuote;
exports.validateConfirmPayment = validateConfirmPayment;
exports.validateTripTransition = validateTripTransition;
exports.validateInspection = validateInspection;
exports.validateGpsLocation = validateGpsLocation;
exports.validateTripMilestone = validateTripMilestone;
exports.validateCreateRefund = validateCreateRefund;
exports.validateCreateDispute = validateCreateDispute;
exports.validateUpdateDispute = validateUpdateDispute;
const authValidation_1 = require("../authValidation");
const AppError_1 = require("../errors/AppError");
function validateRegistration(req, res, next) {
    const body = req.body ?? {};
    const { email, password, role, fullName, phoneNumber, acceptedTerms } = body;
    if (acceptedTerms !== true) {
        return next(new AppError_1.AppError("You must accept the Privacy Policy to register", 400));
    }
    if (!email || !password || !role) {
        return next(new AppError_1.AppError("email, password, and role are required", 400));
    }
    if (typeof role !== "string") {
        return next(new AppError_1.AppError("Invalid input types", 400));
    }
    try {
        const validatedPhoneNumber = role === "DRIVER"
            ? (0, authValidation_1.normalizeKenyanPhoneNumber)(phoneNumber)
            : undefined;
        req.body = {
            ...body,
            ...(0, authValidation_1.validateRegistrationInput)(email, password, fullName),
            phoneNumber: validatedPhoneNumber,
        };
    }
    catch (error) {
        return next(error);
    }
    next();
}
function validateLogin(req, res, next) {
    const body = req.body ?? {};
    const { email, password } = body;
    if (!email || !password) {
        return next(new AppError_1.AppError("email and password are required", 400));
    }
    try {
        req.body = { ...body, ...(0, authValidation_1.validateLoginInput)(email, password) };
    }
    catch (error) {
        return next(error);
    }
    next();
}
function validateTransportRequestCreation(req, res, next) {
    const { customerId, origin, destination, pickupAddress, pickupLatitude, pickupLongitude, destinationAddress, destinationLatitude, destinationLongitude, distanceMeters, estimatedDurationSeconds, routePolyline, vehicleDetailId, make, model, year, registrationNumber, color, engineCC, vehicleType, capacity, travelDateTime, notes, } = req.body;
    if (!origin || !destination) {
        return next(new AppError_1.AppError("origin and destination are required", 400));
    }
    if (typeof origin !== "string" || typeof destination !== "string") {
        return next(new AppError_1.AppError("Invalid input types for transport request", 400));
    }
    const coordinates = [pickupLatitude, pickupLongitude, destinationLatitude, destinationLongitude];
    if (typeof pickupAddress !== "string" || !pickupAddress.trim()
        || typeof destinationAddress !== "string" || !destinationAddress.trim()
        || coordinates.some((coordinate) => typeof coordinate !== "number" || !Number.isFinite(coordinate))) {
        return next(new AppError_1.AppError("Verified pickup and destination addresses and coordinates are required", 400));
    }
    const normalizedPickupAddress = pickupAddress.trim();
    const normalizedDestinationAddress = destinationAddress.trim();
    if ([normalizedPickupAddress, normalizedDestinationAddress].some((address) => /^pinned location$/i.test(address))) {
        return next(new AppError_1.AppError("Enter or resolve an address for both locations", 400));
    }
    if (/approximate city centre/i.test(normalizedPickupAddress) || /approximate city centre/i.test(normalizedDestinationAddress)) {
        return next(new AppError_1.AppError("Approximate development locations cannot be used for transport requests", 400));
    }
    req.body.origin = normalizedPickupAddress;
    req.body.pickupAddress = normalizedPickupAddress;
    req.body.destination = normalizedDestinationAddress;
    req.body.destinationAddress = normalizedDestinationAddress;
    const isInKenya = (latitude, longitude) => latitude >= -5.2 && latitude <= 5.2 && longitude >= 33.5 && longitude <= 42.5;
    if (!isInKenya(pickupLatitude, pickupLongitude) || !isInKenya(destinationLatitude, destinationLongitude)) {
        return next(new AppError_1.AppError("Pickup and destination must be valid locations in Kenya", 400));
    }
    const latitudeDifference = (pickupLatitude - destinationLatitude) * 111320;
    const meanLatitude = ((pickupLatitude + destinationLatitude) / 2) * Math.PI / 180;
    const longitudeDifference = (pickupLongitude - destinationLongitude) * 111320 * Math.cos(meanLatitude);
    if (Math.hypot(latitudeDifference, longitudeDifference) < 20) {
        return next(new AppError_1.AppError("Pickup and destination must be at least 20 metres apart", 400));
    }
    if (distanceMeters !== undefined && (!Number.isInteger(distanceMeters) || distanceMeters <= 0)) {
        return next(new AppError_1.AppError("distanceMeters must be a positive integer when provided", 400));
    }
    if (estimatedDurationSeconds !== undefined && (!Number.isInteger(estimatedDurationSeconds) || estimatedDurationSeconds <= 0)) {
        return next(new AppError_1.AppError("estimatedDurationSeconds must be a positive integer when provided", 400));
    }
    if (routePolyline !== undefined && (typeof routePolyline !== "string" || routePolyline.length > 100000)) {
        return next(new AppError_1.AppError("routePolyline must be a valid string when provided", 400));
    }
    const routeData = [distanceMeters, estimatedDurationSeconds, routePolyline];
    if (routeData.some((value) => value !== undefined) && routeData.some((value) => value === undefined)) {
        return next(new AppError_1.AppError("Driving route distance, duration, and polyline must be provided together", 400));
    }
    const hasLegacyVehicleId = typeof vehicleDetailId === "string" && vehicleDetailId.trim().length > 0;
    const hasVehicleFields = typeof make === "string" && make.trim().length > 0 &&
        typeof model === "string" && model.trim().length > 0 &&
        typeof registrationNumber === "string" && registrationNumber.trim().length > 0 &&
        year !== undefined && year !== null && Number.isFinite(Number(year));
    if (!hasLegacyVehicleId && !hasVehicleFields) {
        return next(new AppError_1.AppError("vehicle details are required: provide make, model, year, and registrationNumber", 400));
    }
    if (customerId && typeof customerId !== "string") {
        return next(new AppError_1.AppError("Invalid customerId", 400));
    }
    if (color !== undefined && typeof color !== "string") {
        return next(new AppError_1.AppError("color must be a string when provided", 400));
    }
    if (year !== undefined && year !== null && !Number.isFinite(Number(year))) {
        return next(new AppError_1.AppError("year must be a valid number", 400));
    }
    if (travelDateTime !== undefined && travelDateTime !== null) {
        const parsed = new Date(travelDateTime);
        if (Number.isNaN(parsed.getTime())) {
            return next(new AppError_1.AppError("travelDateTime must be a valid ISO date string", 400));
        }
    }
    if (engineCC !== undefined && engineCC !== null) {
        if (typeof engineCC !== "number" || Number.isNaN(engineCC) || engineCC <= 0) {
            return next(new AppError_1.AppError("engineCC must be a positive number", 400));
        }
    }
    if (vehicleType !== undefined && typeof vehicleType !== "string") {
        return next(new AppError_1.AppError("vehicleType must be a string when provided", 400));
    }
    if (capacity !== undefined && capacity !== null) {
        if (!Number.isInteger(Number(capacity)) || Number(capacity) <= 0) {
            return next(new AppError_1.AppError("capacity must be a positive integer", 400));
        }
    }
    if (notes !== undefined && typeof notes !== "string") {
        return next(new AppError_1.AppError("notes must be a string when provided", 400));
    }
    next();
}
function validateCreateDriverQuote(req, res, next) {
    const { amount, fuelBudget, message } = req.body;
    if (amount === undefined || amount === null) {
        return next(new AppError_1.AppError("amount is required", 400));
    }
    if (typeof amount !== "number" || Number.isNaN(amount) || amount <= 0) {
        return next(new AppError_1.AppError("amount must be a positive number", 400));
    }
    if (fuelBudget !== undefined && fuelBudget !== null) {
        if (typeof fuelBudget !== "number" || Number.isNaN(fuelBudget) || fuelBudget < 0) {
            return next(new AppError_1.AppError("fuelBudget must be a non-negative number", 400));
        }
    }
    if (message !== undefined && typeof message !== "string") {
        return next(new AppError_1.AppError("message must be a string", 400));
    }
    next();
}
function validateConfirmPayment(req, res, next) {
    const { providerReference, providerCallbackReference } = req.body;
    if (!providerReference || typeof providerReference !== "string" || !providerReference.trim()) {
        return next(new AppError_1.AppError("providerReference is required and must be a non-empty string", 400));
    }
    if (providerCallbackReference !== undefined && typeof providerCallbackReference !== "string") {
        return next(new AppError_1.AppError("providerCallbackReference must be a string", 400));
    }
    next();
}
function validateTripTransition(req, res, next) {
    const { action, reason } = req.body;
    if (!action || typeof action !== "string") {
        return next(new AppError_1.AppError("action is required and must be a string", 400));
    }
    if (action === "cancelTrip") {
        if (!reason || typeof reason !== "string") {
            return next(new AppError_1.AppError("reason is required and must be a string for cancellation", 400));
        }
        if (reason.trim().length === 0) {
            return next(new AppError_1.AppError("reason must not be empty", 400));
        }
    }
    next();
}
function validateInspection(req, res, next) {
    const { type, photoUrls, odometer, odometerPhotoUrl, fuelLevel, vehicleCondition, damageNotes, observations, handoverConfirmed, } = req.body;
    if (!type || (type !== "PICKUP" && type !== "DELIVERY")) {
        return next(new AppError_1.AppError("type is required and must be PICKUP or DELIVERY", 400));
    }
    if (!Array.isArray(photoUrls) || photoUrls.length === 0 || !photoUrls.every((url) => typeof url === "string")) {
        return next(new AppError_1.AppError("photoUrls is required and must be a non-empty array of strings", 400));
    }
    if (odometer !== undefined && (typeof odometer !== "number" || Number.isNaN(odometer) || odometer < 0)) {
        return next(new AppError_1.AppError("odometer must be a non-negative number when provided", 400));
    }
    if (typeof odometerPhotoUrl !== "string" || !odometerPhotoUrl.trim()) {
        return next(new AppError_1.AppError("odometerPhotoUrl is required", 400));
    }
    if (fuelLevel !== undefined && (typeof fuelLevel !== "number" || Number.isNaN(fuelLevel) || fuelLevel < 0)) {
        return next(new AppError_1.AppError("fuelLevel must be a non-negative number", 400));
    }
    if (!vehicleCondition || typeof vehicleCondition !== "string") {
        return next(new AppError_1.AppError("vehicleCondition is required and must be a string", 400));
    }
    if (damageNotes !== undefined && typeof damageNotes !== "string") {
        return next(new AppError_1.AppError("damageNotes must be a string", 400));
    }
    if (observations !== undefined && typeof observations !== "string") {
        return next(new AppError_1.AppError("observations must be a string", 400));
    }
    if (typeof handoverConfirmed !== "boolean") {
        return next(new AppError_1.AppError("handoverConfirmed is required and must be a boolean", 400));
    }
    next();
}
function validateGpsLocation(req, res, next) {
    const { latitude, longitude, timestamp, accuracy } = req.body;
    if (typeof latitude !== "number" || Number.isNaN(latitude) || latitude < -90 || latitude > 90) {
        return next(new AppError_1.AppError("latitude is required and must be a number between -90 and 90", 400));
    }
    if (typeof longitude !== "number" || Number.isNaN(longitude) || longitude < -180 || longitude > 180) {
        return next(new AppError_1.AppError("longitude is required and must be a number between -180 and 180", 400));
    }
    if (timestamp !== undefined) {
        if (typeof timestamp !== "string") {
            return next(new AppError_1.AppError("timestamp must be a valid ISO date string", 400));
        }
        const parsed = new Date(timestamp);
        if (Number.isNaN(parsed.getTime())) {
            return next(new AppError_1.AppError("timestamp must be a valid ISO date string", 400));
        }
    }
    if (accuracy !== undefined && (typeof accuracy !== "number" || Number.isNaN(accuracy) || accuracy < 0)) {
        return next(new AppError_1.AppError("accuracy must be a non-negative number", 400));
    }
    next();
}
const MILESTONE_TYPES = new Set([
    "PICKUP_COMPLETED",
    "TRIP_STARTED",
    "FUEL_STOP",
    "ROUTE_MILESTONE",
    "DELAY",
    "DESTINATION_REACHED",
    "DELIVERY_INSPECTION_STARTED",
    "DELIVERY_COMPLETED",
    "OTHER",
]);
function validateTripMilestone(req, res, next) {
    const { type, eventTime, latitude, longitude, accuracy, notes } = req.body;
    if (!type || typeof type !== "string" || !MILESTONE_TYPES.has(type)) {
        return next(new AppError_1.AppError("type is required and must be one of the supported milestone types", 400));
    }
    if (eventTime !== undefined) {
        const parsed = new Date(eventTime);
        if (Number.isNaN(parsed.getTime())) {
            return next(new AppError_1.AppError("eventTime must be a valid ISO date string", 400));
        }
    }
    if (latitude !== undefined && (typeof latitude !== "number" || Number.isNaN(latitude) || latitude < -90 || latitude > 90)) {
        return next(new AppError_1.AppError("latitude must be a number between -90 and 90", 400));
    }
    if (longitude !== undefined && (typeof longitude !== "number" || Number.isNaN(longitude) || longitude < -180 || longitude > 180)) {
        return next(new AppError_1.AppError("longitude must be a number between -180 and 180", 400));
    }
    if (accuracy !== undefined && (typeof accuracy !== "number" || Number.isNaN(accuracy) || accuracy < 0)) {
        return next(new AppError_1.AppError("accuracy must be a non-negative number", 400));
    }
    if (notes !== undefined && typeof notes !== "string") {
        return next(new AppError_1.AppError("notes must be a string", 400));
    }
    next();
}
function validateCreateRefund(req, res, next) {
    const { amount, reason } = req.body;
    if (amount === undefined || amount === null) {
        return next(new AppError_1.AppError("amount is required", 400));
    }
    if (typeof amount !== "number" || Number.isNaN(amount) || amount <= 0) {
        return next(new AppError_1.AppError("amount must be a positive number", 400));
    }
    if (!reason || typeof reason !== "string") {
        return next(new AppError_1.AppError("reason is required and must be a string", 400));
    }
    next();
}
function validateCreateDispute(req, res, next) {
    const { description, category, priority } = req.body;
    if (!description || typeof description !== "string") {
        return next(new AppError_1.AppError("description is required and must be a string", 400));
    }
    if (description.trim().length === 0) {
        return next(new AppError_1.AppError("description must not be empty", 400));
    }
    const allowedCategories = [
        "VEHICLE_CONDITION",
        "DRIVER_CONDUCT",
        "PAYMENT",
        "FUEL",
        "DELIVERY",
        "DESTINATION",
        "DAMAGE",
        "OTHER",
    ];
    if (category !== undefined) {
        if (typeof category !== "string" || !allowedCategories.includes(category)) {
            return next(new AppError_1.AppError("category is invalid", 400));
        }
    }
    const allowedPriorities = ["LOW", "NORMAL", "HIGH"];
    if (priority !== undefined) {
        if (typeof priority !== "string" || !allowedPriorities.includes(priority)) {
            return next(new AppError_1.AppError("priority is invalid", 400));
        }
    }
    next();
}
function validateUpdateDispute(req, res, next) {
    const { status, resolutionType, resolutionAmount, resolutionSummary } = req.body;
    if (status !== undefined && typeof status !== "string") {
        return next(new AppError_1.AppError("status must be a string", 400));
    }
    if (resolutionType !== undefined && typeof resolutionType !== "string") {
        return next(new AppError_1.AppError("resolutionType must be a string", 400));
    }
    if (resolutionAmount !== undefined && (typeof resolutionAmount !== "number" || Number.isNaN(resolutionAmount) || resolutionAmount < 0)) {
        return next(new AppError_1.AppError("resolutionAmount must be a non-negative number", 400));
    }
    if (resolutionSummary !== undefined && typeof resolutionSummary !== "string") {
        return next(new AppError_1.AppError("resolutionSummary must be a string", 400));
    }
    next();
}
