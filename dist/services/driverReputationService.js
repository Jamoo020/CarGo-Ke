"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDriverReputation = getDriverReputation;
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
async function getDriverReputation(driverId) {
    const driver = await db_1.prisma.driver.findUnique({
        where: { id: driverId },
        select: { id: true },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver not found", 404);
    }
    const [completedTrips, totalCompletedTrips, reviews, reviewAggregate] = await Promise.all([
        db_1.prisma.trip.findMany({
            where: { driverId: driver.id, status: client_1.TripStatus.COMPLETED },
            select: {
                id: true,
                vehicleDetail: {
                    select: { make: true, model: true, year: true },
                },
            },
            orderBy: { createdAt: "desc" },
            take: 10,
        }),
        db_1.prisma.trip.count({
            where: { driverId: driver.id, status: client_1.TripStatus.COMPLETED },
        }),
        db_1.prisma.review.findMany({
            where: { driverId: driver.id },
            select: {
                id: true,
                rating: true,
                comment: true,
                createdAt: true,
                customer: { select: { fullName: true } },
            },
            orderBy: { createdAt: "desc" },
        }),
        db_1.prisma.review.aggregate({
            where: { driverId: driver.id },
            _avg: { rating: true },
            _count: { _all: true },
        }),
    ]);
    return {
        driverId: driver.id,
        averageRating: reviewAggregate._avg.rating,
        totalReviews: reviewAggregate._count._all,
        totalCompletedTrips,
        completedTrips,
        reviews,
    };
}
