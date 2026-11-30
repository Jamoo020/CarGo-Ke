import { NextFunction, Request, Response } from "express";
import {
  normalizeKenyanPhoneNumber,
  validateLoginInput,
  validateRegistrationInput,
} from "../authValidation";
import { AppError } from "../errors/AppError";

export function validateRegistration(req: Request, res: Response, next: NextFunction) {
  const body = req.body ?? {};
  const { email, password, role, fullName, phoneNumber, acceptedTerms } = body;
  if (acceptedTerms !== true) {
    return next(new AppError("You must accept the Privacy Policy to register", 400));
  }

  if (!email || !password || !role) {
    return next(new AppError("email, password, and role are required", 400));
  }

  if (typeof role !== "string") {
    return next(new AppError("Invalid input types", 400));
  }

  try {
    const validatedPhoneNumber = role === "DRIVER"
      ? normalizeKenyanPhoneNumber(phoneNumber)
      : undefined;
    req.body = {
      ...body,
      ...validateRegistrationInput(email, password, fullName),
      phoneNumber: validatedPhoneNumber,
    };
  } catch (error) {
    return next(error);
  }

  next();
}

export function validateLogin(req: Request, res: Response, next: NextFunction) {
  const body = req.body ?? {};
  const { email, password } = body;
  if (!email || !password) {
    return next(new AppError("email and password are required", 400));
  }

  try {
    req.body = { ...body, ...validateLoginInput(email, password) };
  } catch (error) {
    return next(error);
  }

  next();
}

export function validateTransportRequestCreation(req: Request, res: Response, next: NextFunction) {
  const {
    customerId, origin, destination, pickupAddress, pickupLatitude, pickupLongitude,
    destinationAddress, destinationLatitude, destinationLongitude, distanceMeters,
    estimatedDurationSeconds, routePolyline, vehicleDetailId, make, model, year,
    registrationNumber, color, engineCC, vehicleType, capacity, travelDateTime, notes,
  } = req.body;

  if (!origin || !destination) {
    return next(new AppError("origin and destination are required", 400));
  }

  if (typeof origin !== "string" || typeof destination !== "string") {
    return next(new AppError("Invalid input types for transport request", 400));
  }

  const coordinates = [pickupLatitude, pickupLongitude, destinationLatitude, destinationLongitude];
  if (
    typeof pickupAddress !== "string" || !pickupAddress.trim()
    || typeof destinationAddress !== "string" || !destinationAddress.trim()
    || coordinates.some((coordinate) => typeof coordinate !== "number" || !Number.isFinite(coordinate))
  ) {
    return next(new AppError("Verified pickup and destination addresses and coordinates are required", 400));
  }
  const normalizedPickupAddress = pickupAddress.trim();
  const normalizedDestinationAddress = destinationAddress.trim();
  if ([normalizedPickupAddress, normalizedDestinationAddress].some((address) => /^pinned location$/i.test(address))) {
    return next(new AppError("Enter or resolve an address for both locations", 400));
  }
  if (/approximate city centre/i.test(normalizedPickupAddress) || /approximate city centre/i.test(normalizedDestinationAddress)) {
    return next(new AppError("Approximate development locations cannot be used for transport requests", 400));
  }
  req.body.origin = normalizedPickupAddress;
  req.body.pickupAddress = normalizedPickupAddress;
  req.body.destination = normalizedDestinationAddress;
  req.body.destinationAddress = normalizedDestinationAddress;

  const isInKenya = (latitude: number, longitude: number) =>
    latitude >= -5.2 && latitude <= 5.2 && longitude >= 33.5 && longitude <= 42.5;
  if (!isInKenya(pickupLatitude, pickupLongitude) || !isInKenya(destinationLatitude, destinationLongitude)) {
    return next(new AppError("Pickup and destination must be valid locations in Kenya", 400));
  }

  const latitudeDifference = (pickupLatitude - destinationLatitude) * 111_320;
  const meanLatitude = ((pickupLatitude + destinationLatitude) / 2) * Math.PI / 180;
  const longitudeDifference = (pickupLongitude - destinationLongitude) * 111_320 * Math.cos(meanLatitude);
  if (Math.hypot(latitudeDifference, longitudeDifference) < 20) {
    return next(new AppError("Pickup and destination must be at least 20 metres apart", 400));
  }

  if (distanceMeters !== undefined && (!Number.isInteger(distanceMeters) || distanceMeters <= 0)) {
    return next(new AppError("distanceMeters must be a positive integer when provided", 400));
  }
  if (estimatedDurationSeconds !== undefined && (!Number.isInteger(estimatedDurationSeconds) || estimatedDurationSeconds <= 0)) {
    return next(new AppError("estimatedDurationSeconds must be a positive integer when provided", 400));
  }
  if (routePolyline !== undefined && (typeof routePolyline !== "string" || routePolyline.length > 100_000)) {
    return next(new AppError("routePolyline must be a valid string when provided", 400));
  }
  const routeData = [distanceMeters, estimatedDurationSeconds, routePolyline];
  if (routeData.some((value) => value !== undefined) && routeData.some((value) => value === undefined)) {
    return next(new AppError("Driving route distance, duration, and polyline must be provided together", 400));
  }

  const hasLegacyVehicleId = typeof vehicleDetailId === "string" && vehicleDetailId.trim().length > 0;
  const hasVehicleFields =
    typeof make === "string" && make.trim().length > 0 &&
    typeof model === "string" && model.trim().length > 0 &&
    typeof registrationNumber === "string" && registrationNumber.trim().length > 0 &&
    year !== undefined && year !== null && Number.isFinite(Number(year));

  if (!hasLegacyVehicleId && !hasVehicleFields) {
    return next(new AppError("vehicle details are required: provide make, model, year, and registrationNumber", 400));
  }

  if (customerId && typeof customerId !== "string") {
    return next(new AppError("Invalid customerId", 400));
  }

  if (color !== undefined && typeof color !== "string") {
    return next(new AppError("color must be a string when provided", 400));
  }

  if (year !== undefined && year !== null && !Number.isFinite(Number(year))) {
    return next(new AppError("year must be a valid number", 400));
  }

  if (travelDateTime !== undefined && travelDateTime !== null) {
    const parsed = new Date(travelDateTime);
    if (Number.isNaN(parsed.getTime())) {
      return next(new AppError("travelDateTime must be a valid ISO date string", 400));
    }
  }

  if (engineCC !== undefined && engineCC !== null) {
    if (typeof engineCC !== "number" || Number.isNaN(engineCC) || engineCC <= 0) {
      return next(new AppError("engineCC must be a positive number", 400));
    }
  }

  if (vehicleType !== undefined && typeof vehicleType !== "string") {
    return next(new AppError("vehicleType must be a string when provided", 400));
  }

  if (capacity !== undefined && capacity !== null) {
    if (!Number.isInteger(Number(capacity)) || Number(capacity) <= 0) {
      return next(new AppError("capacity must be a positive integer", 400));
    }
  }

  if (notes !== undefined && typeof notes !== "string") {
    return next(new AppError("notes must be a string when provided", 400));
  }

  next();
}

export function validateCreateDriverQuote(req: Request, res: Response, next: NextFunction) {
  const { amount, fuelBudget, message } = req.body;

  if (amount === undefined || amount === null) {
    return next(new AppError("amount is required", 400));
  }

  if (typeof amount !== "number" || Number.isNaN(amount) || amount <= 0) {
    return next(new AppError("amount must be a positive number", 400));
  }

  if (fuelBudget !== undefined && fuelBudget !== null) {
    if (typeof fuelBudget !== "number" || Number.isNaN(fuelBudget) || fuelBudget < 0) {
      return next(new AppError("fuelBudget must be a non-negative number", 400));
    }
  }

  if (message !== undefined && typeof message !== "string") {
    return next(new AppError("message must be a string", 400));
  }

  next();
}

export function validateConfirmPayment(req: Request, res: Response, next: NextFunction) {
  const { providerReference, providerCallbackReference } = req.body;

  if (!providerReference || typeof providerReference !== "string" || !providerReference.trim()) {
    return next(new AppError("providerReference is required and must be a non-empty string", 400));
  }

  if (providerCallbackReference !== undefined && typeof providerCallbackReference !== "string") {
    return next(new AppError("providerCallbackReference must be a string", 400));
  }

  next();
}

export function validateTripTransition(req: Request, res: Response, next: NextFunction) {
  const { action, reason } = req.body;
  if (!action || typeof action !== "string") {
    return next(new AppError("action is required and must be a string", 400));
  }

  if (action === "cancelTrip") {
    if (!reason || typeof reason !== "string") {
      return next(new AppError("reason is required and must be a string for cancellation", 400));
    }
    if (reason.trim().length === 0) {
      return next(new AppError("reason must not be empty", 400));
    }
  }

  next();
}

export function validateInspection(req: Request, res: Response, next: NextFunction) {
  const {
    type,
    photoUrls,
    odometer,
    odometerPhotoUrl,
    fuelLevel,
    vehicleCondition,
    damageNotes,
    observations,
    handoverConfirmed,
  } = req.body;

  if (!type || (type !== "PICKUP" && type !== "DELIVERY")) {
    return next(new AppError("type is required and must be PICKUP or DELIVERY", 400));
  }

  if (!Array.isArray(photoUrls) || photoUrls.length === 0 || !photoUrls.every((url) => typeof url === "string")) {
    return next(new AppError("photoUrls is required and must be a non-empty array of strings", 400));
  }

  if (odometer !== undefined && (typeof odometer !== "number" || Number.isNaN(odometer) || odometer < 0)) {
    return next(new AppError("odometer must be a non-negative number when provided", 400));
  }

  if (typeof odometerPhotoUrl !== "string" || !odometerPhotoUrl.trim()) {
    return next(new AppError("odometerPhotoUrl is required", 400));
  }

  if (fuelLevel !== undefined && (typeof fuelLevel !== "number" || Number.isNaN(fuelLevel) || fuelLevel < 0)) {
    return next(new AppError("fuelLevel must be a non-negative number", 400));
  }

  if (!vehicleCondition || typeof vehicleCondition !== "string") {
    return next(new AppError("vehicleCondition is required and must be a string", 400));
  }

  if (damageNotes !== undefined && typeof damageNotes !== "string") {
    return next(new AppError("damageNotes must be a string", 400));
  }

  if (observations !== undefined && typeof observations !== "string") {
    return next(new AppError("observations must be a string", 400));
  }

  if (typeof handoverConfirmed !== "boolean") {
    return next(new AppError("handoverConfirmed is required and must be a boolean", 400));
  }

  next();
}

export function validateGpsLocation(req: Request, res: Response, next: NextFunction) {
  const { latitude, longitude, timestamp, accuracy } = req.body;

  if (typeof latitude !== "number" || Number.isNaN(latitude) || latitude < -90 || latitude > 90) {
    return next(new AppError("latitude is required and must be a number between -90 and 90", 400));
  }

  if (typeof longitude !== "number" || Number.isNaN(longitude) || longitude < -180 || longitude > 180) {
    return next(new AppError("longitude is required and must be a number between -180 and 180", 400));
  }

  if (timestamp !== undefined) {
    if (typeof timestamp !== "string") {
      return next(new AppError("timestamp must be a valid ISO date string", 400));
    }
    const parsed = new Date(timestamp);
    if (Number.isNaN(parsed.getTime())) {
      return next(new AppError("timestamp must be a valid ISO date string", 400));
    }
  }

  if (accuracy !== undefined && (typeof accuracy !== "number" || Number.isNaN(accuracy) || accuracy < 0)) {
    return next(new AppError("accuracy must be a non-negative number", 400));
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

export function validateTripMilestone(req: Request, res: Response, next: NextFunction) {
  const { type, eventTime, latitude, longitude, accuracy, notes } = req.body;

  if (!type || typeof type !== "string" || !MILESTONE_TYPES.has(type)) {
    return next(new AppError("type is required and must be one of the supported milestone types", 400));
  }

  if (eventTime !== undefined) {
    const parsed = new Date(eventTime);
    if (Number.isNaN(parsed.getTime())) {
      return next(new AppError("eventTime must be a valid ISO date string", 400));
    }
  }

  if (latitude !== undefined && (typeof latitude !== "number" || Number.isNaN(latitude) || latitude < -90 || latitude > 90)) {
    return next(new AppError("latitude must be a number between -90 and 90", 400));
  }

  if (longitude !== undefined && (typeof longitude !== "number" || Number.isNaN(longitude) || longitude < -180 || longitude > 180)) {
    return next(new AppError("longitude must be a number between -180 and 180", 400));
  }

  if (accuracy !== undefined && (typeof accuracy !== "number" || Number.isNaN(accuracy) || accuracy < 0)) {
    return next(new AppError("accuracy must be a non-negative number", 400));
  }

  if (notes !== undefined && typeof notes !== "string") {
    return next(new AppError("notes must be a string", 400));
  }

  next();
}

export function validateCreateRefund(req: Request, res: Response, next: NextFunction) {
  const { amount, reason } = req.body;

  if (amount === undefined || amount === null) {
    return next(new AppError("amount is required", 400));
  }
  if (typeof amount !== "number" || Number.isNaN(amount) || amount <= 0) {
    return next(new AppError("amount must be a positive number", 400));
  }
  if (!reason || typeof reason !== "string") {
    return next(new AppError("reason is required and must be a string", 400));
  }
  next();
}

export function validateCreateDispute(req: Request, res: Response, next: NextFunction) {
  const { description, category, priority } = req.body;

  if (!description || typeof description !== "string") {
    return next(new AppError("description is required and must be a string", 400));
  }

  if (description.trim().length === 0) {
    return next(new AppError("description must not be empty", 400));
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
      return next(new AppError("category is invalid", 400));
    }
  }

  const allowedPriorities = ["LOW", "NORMAL", "HIGH"];
  if (priority !== undefined) {
    if (typeof priority !== "string" || !allowedPriorities.includes(priority)) {
      return next(new AppError("priority is invalid", 400));
    }
  }

  next();
}

export function validateUpdateDispute(req: Request, res: Response, next: NextFunction) {
  const { status, resolutionType, resolutionAmount, resolutionSummary } = req.body;

  if (status !== undefined && typeof status !== "string") {
    return next(new AppError("status must be a string", 400));
  }

  if (resolutionType !== undefined && typeof resolutionType !== "string") {
    return next(new AppError("resolutionType must be a string", 400));
  }

  if (resolutionAmount !== undefined && (typeof resolutionAmount !== "number" || Number.isNaN(resolutionAmount) || resolutionAmount < 0)) {
    return next(new AppError("resolutionAmount must be a non-negative number", 400));
  }

  if (resolutionSummary !== undefined && typeof resolutionSummary !== "string") {
    return next(new AppError("resolutionSummary must be a string", 400));
  }

  next();
}
