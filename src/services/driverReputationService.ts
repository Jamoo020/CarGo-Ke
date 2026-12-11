import { TripStatus } from "@prisma/client";
import { prisma } from "../db";
import { AppError } from "../errors/AppError";

export async function getDriverReputation(driverId: string) {
  const driver = await prisma.driver.findUnique({
    where: { id: driverId },
    select: { id: true },
  });
  if (!driver) {
    throw new AppError("Driver not found", 404);
  }

  const [completedTrips, totalCompletedTrips, reviews, reviewAggregate] = await Promise.all([
    prisma.trip.findMany({
      where: { driverId: driver.id, status: TripStatus.COMPLETED },
      select: {
        id: true,
        vehicleDetail: {
          select: { make: true, model: true, year: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    prisma.trip.count({
      where: { driverId: driver.id, status: TripStatus.COMPLETED },
    }),
    prisma.review.findMany({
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
    prisma.review.aggregate({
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
