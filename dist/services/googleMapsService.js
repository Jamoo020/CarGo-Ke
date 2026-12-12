"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.calculateRoute = calculateRoute;
const AppError_1 = require("../errors/AppError");
/**
 * Calculate a driving route using Google Routes API. Never return straight-line
 * distance or estimated duration as a substitute for a driving route.
 */
async function calculateRoute(input) {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY;
    if (!apiKey) {
        throw new AppError_1.AppError("Google Routes API is not configured", 503);
    }
    console.log("[Google Routes] Calculating route using Google Routes API");
    const payload = {
        origin: {
            location: {
                latLng: {
                    latitude: input.origin.latitude,
                    longitude: input.origin.longitude,
                },
            },
        },
        destination: {
            location: {
                latLng: {
                    latitude: input.destination.latitude,
                    longitude: input.destination.longitude,
                },
            },
        },
        travelMode: "DRIVE",
    };
    try {
        const response = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Goog-Api-Key": apiKey,
            },
            body: JSON.stringify(payload),
        });
        if (!response.ok) {
            const errorBody = await response.text();
            console.error(`Google Routes API error: ${response.status} ${errorBody}`);
            throw new AppError_1.AppError("Unable to calculate route. Please try again later.", 503);
        }
        const data = await response.json();
        if (!data.routes || data.routes.length === 0) {
            throw new AppError_1.AppError("No route found between these locations", 400);
        }
        const route = data.routes[0];
        const durationMs = parseDuration(route.duration);
        if (!Number.isFinite(route.distanceMeters)
            || route.distanceMeters <= 0
            || !Number.isFinite(durationMs)
            || durationMs <= 0
            || !route.polyline?.encodedPolyline) {
            throw new AppError_1.AppError("Google Routes API returned incomplete route details", 503);
        }
        console.log(`[Google Routes] Route calculated: ${route.distanceMeters}m, ` +
            `${Math.round(durationMs / 1000)}s`);
        return {
            distanceMeters: route.distanceMeters,
            estimatedDurationSeconds: Math.round(durationMs / 1000),
            routePolyline: route.polyline?.encodedPolyline,
        };
    }
    catch (error) {
        if (error instanceof AppError_1.AppError) {
            throw error;
        }
        console.error("Google Routes API error:", error);
        throw new AppError_1.AppError("Failed to calculate route. Please try again later.", 503);
    }
}
function parseDuration(duration) {
    // Google returns duration like "123.456s"
    const match = duration.match(/^(\d+(?:\.\d+)?)s$/);
    if (!match) {
        return 0;
    }
    return parseFloat(match[1]) * 1000; // convert to milliseconds
}
