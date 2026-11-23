import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db";
import type { PrismaTransactionClient } from "../db";
import { AppError } from "../errors/AppError";
import {
  LedgerDirection,
  LedgerEventType,
  TripStatus,
  UserRole,
  PaymentStatus,
  PaymentAttemptStatus,
} from "@prisma/client";
import { initializeTripWalletTx } from "./walletService";
import { config } from "../config";
import { calculateCarGoFee, toCents } from "../lib/money";

export interface CurrentUser {
  userId: string;
  role: UserRole;
}

export interface ProviderPaymentCallbackPayload {
  providerReference: string;
  amount: number;
  currency: string;
  status: string;
  providerCallbackReference?: string;
  failureReason?: string;
  paymentId?: string;
  tripId?: string;
}

type PaymentAttemptWithPayment = Prisma.PaymentAttemptGetPayload<{
  include: { payment: { include: { trip: true } } };
}>;

async function isActiveRepresentativeForCustomer(customerId: string, representativeId: string) {
  const link = await prisma.customerRepresentative.findFirst({
    where: {
      customerId,
      representativeId,
      status: "ACTIVE",
      revokedAt: null,
    },
  });

  return Boolean(link);
}

async function verifyCustomerOrRepresentativeForTrip(tripId: string, currentUser: CurrentUser) {
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: { transportRequest: true },
  });

  if (!trip) {
    throw new AppError("Trip not found", 404);
  }

  if (currentUser.role === UserRole.CUSTOMER) {
    if (trip.customerId !== currentUser.userId) {
      throw new AppError("Forbidden", 403);
    }
    return trip;
  }

  if (currentUser.role === UserRole.AUTHORIZED_REPRESENTATIVE) {
    const transportRequest = trip.transportRequest;
    const authorized =
      transportRequest.authorizedRepresentativeId === currentUser.userId ||
      (await isActiveRepresentativeForCustomer(transportRequest.customerId, currentUser.userId));

    if (!authorized) {
      throw new AppError("Forbidden", 403);
    }

    return trip;
  }

  if (currentUser.role === UserRole.ADMIN) {
    return trip;
  }

  throw new AppError("Forbidden", 403);
}

function parseProviderPaymentStatus(status: string) {
  const normalized = status.trim().toLowerCase();
  if (["confirmed", "paid", "success", "completed", "succeeded"].includes(normalized)) {
    return PaymentStatus.CONFIRMED;
  }

  if (["failed", "failure", "rejected", "declined", "cancelled", "canceled", "error"].includes(normalized)) {
    return PaymentStatus.FAILED;
  }

  return null;
}

export function resolveMockPaymentStatus(providerReference?: string): PaymentStatus {
  const normalized = (providerReference ?? "mock_success").trim().toLowerCase();

  if (normalized.includes("fail") || normalized.includes("error") || normalized.includes("decline")) {
    return PaymentStatus.FAILED;
  }

  return PaymentStatus.CONFIRMED;
}

async function finalizePaymentStatus(
  tx: PrismaTransactionClient,
  attempt: PaymentAttemptWithPayment,
  status: PaymentStatus,
  callbackReference?: string,
  failureReason?: string,
) {
  const payment = attempt.payment;
  if (!payment || !attempt.providerReference || payment.providerReference !== attempt.providerReference) {
    throw new AppError("Payment attempt is not the current attempt for this payment", 409);
  }

  const attemptStatus = status === PaymentStatus.CONFIRMED
    ? PaymentAttemptStatus.SUCCESS
    : PaymentAttemptStatus.FAILED;

  if (attempt.status === attemptStatus && payment.status === status) {
    if (status === PaymentStatus.CONFIRMED && payment.trip.status !== TripStatus.BOOKED) {
      throw new AppError("Trip status mismatch for already confirmed payment", 409);
    }
    return payment;
  }

  if (attempt.status !== PaymentAttemptStatus.PENDING || payment.status !== PaymentStatus.PENDING) {
    throw new AppError("Payment attempt is no longer pending", 409);
  }

  if (status === PaymentStatus.FAILED) {
    const attemptUpdate = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
      data: {
        status: PaymentAttemptStatus.FAILED,
        providerCallbackReference: callbackReference ?? attempt.providerCallbackReference,
        failureReason: failureReason ?? null,
      },
    });
    const update = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: PaymentStatus.PENDING,
        providerReference: attempt.providerReference,
      },
      data: {
        status: PaymentStatus.FAILED,
        providerCallbackReference: callbackReference ?? payment.providerCallbackReference,
      },
    });
    if (attemptUpdate.count !== 1 || update.count !== 1) {
      throw new AppError("Payment status changed while processing the callback", 409);
    }
    const updated = await tx.payment.findUnique({ where: { id: payment.id }, include: { trip: true } });
    if (!updated) throw new AppError("Payment not found", 404);
    return updated;
  }

  if (status === PaymentStatus.CONFIRMED) {
    if (payment.trip.status !== TripStatus.PAYMENT_PENDING) {
      throw new AppError("Trip is not awaiting payment confirmation", 400);
    }

    const pendingCancellation = await tx.cancellation.findUnique({
      where: { pendingTripId: payment.tripId },
      select: { id: true },
    });
    if (pendingCancellation) {
      throw new AppError("Trip is pending cancellation review", 409);
    }

    const attemptUpdate = await tx.paymentAttempt.updateMany({
      where: { id: attempt.id, status: PaymentAttemptStatus.PENDING },
      data: {
        status: PaymentAttemptStatus.SUCCESS,
        providerCallbackReference: callbackReference ?? attempt.providerCallbackReference,
        failureReason: null,
      },
    });
    const paymentUpdate = await tx.payment.updateMany({
      where: {
        id: payment.id,
        status: PaymentStatus.PENDING,
        providerReference: attempt.providerReference,
      },
      data: {
        status: PaymentStatus.CONFIRMED,
        providerCallbackReference: callbackReference ?? payment.providerCallbackReference,
      },
    });
    if (attemptUpdate.count !== 1 || paymentUpdate.count !== 1) {
      throw new AppError("Payment status changed while processing the callback", 409);
    }

    const tripUpdate = await tx.trip.updateMany({
      where: { id: payment.tripId, status: TripStatus.PAYMENT_PENDING },
      data: { status: TripStatus.BOOKED },
    });
    if (tripUpdate.count !== 1) {
      throw new AppError("Trip is no longer awaiting payment confirmation", 409);
    }

    await tx.transportRequest.update({
      where: { id: payment.trip.transportRequestId },
      data: { status: TripStatus.BOOKED },
    });

    const cargoFee = calculateCarGoFee(
      payment.trip.driverFee,
      payment.trip.fuelBudget ?? 0,
    );
    await tx.ledgerEntry.create({
      data: {
        tripId: payment.tripId,
        eventType: LedgerEventType.PAYMENT_RECEIVED,
        amountCents: toCents(payment.amount),
        direction: LedgerDirection.INFLOW,
        description: "Customer booking payment received",
        referenceId: payment.id,
        idempotencyKey: `payment:${payment.id}:received`,
      },
    });
    await tx.ledgerEntry.create({
      data: {
        tripId: payment.tripId,
        eventType: LedgerEventType.CARGO_FEE_COLLECTED,
        amountCents: cargoFee.carGoFeeCents,
        direction: LedgerDirection.OUTFLOW,
        description: "7% CarGo fee collected",
        referenceId: payment.id,
        idempotencyKey: `payment:${payment.id}:cargo-fee`,
      },
    });

    await initializeTripWalletTx(tx, payment.id);
    const updatedPayment = await tx.payment.findUnique({ where: { id: payment.id }, include: { trip: true } });
    if (!updatedPayment) throw new AppError("Payment not found", 404);
    return updatedPayment;
  }

  throw new AppError("Unsupported payment status", 400);
}

export async function processProviderPaymentCallback(
  payload: ProviderPaymentCallbackPayload,
) {
  if (
    !payload ||
    typeof payload.providerReference !== "string" ||
    !payload.providerReference.trim() ||
    typeof payload.status !== "string" ||
    typeof payload.currency !== "string" ||
    (payload.providerCallbackReference !== undefined && typeof payload.providerCallbackReference !== "string") ||
    (payload.failureReason !== undefined && typeof payload.failureReason !== "string")
  ) {
    throw new AppError("Invalid payment callback payload", 400);
  }

  if (payload.currency !== config.paymentProviderCurrency) {
    throw new AppError("Invalid payment currency", 400);
  }

  if (typeof payload.amount !== "number" || Number.isNaN(payload.amount) || payload.amount <= 0) {
    throw new AppError("Invalid payment amount", 400);
  }

  const status = parseProviderPaymentStatus(payload.status);
  if (!status) {
    throw new AppError("Unsupported payment status", 400);
  }

  const attempt = await prisma.paymentAttempt.findUnique({
    where: { providerReference: payload.providerReference },
    include: { payment: { include: { trip: true } } },
  });
  if (!attempt?.payment) {
    throw new AppError("Payment attempt not found", 404);
  }
  const payment = attempt.payment;

  if (payload.paymentId && payload.paymentId !== payment.id) {
    throw new AppError("Payment reference mismatch", 400);
  }

  if (payload.tripId && payload.tripId !== payment.tripId) {
    throw new AppError("Payment trip mismatch", 400);
  }

  if (payload.providerReference !== attempt.providerReference) {
    throw new AppError("Provider reference mismatch", 400);
  }

  if (
    toCents(payload.amount) !== toCents(attempt.amount) ||
    toCents(payload.amount) !== toCents(payment.amount)
  ) {
    throw new AppError("Payment amount mismatch", 400);
  }

  const attemptStatus = status === PaymentStatus.CONFIRMED
    ? PaymentAttemptStatus.SUCCESS
    : PaymentAttemptStatus.FAILED;
  if (attempt.status === attemptStatus) {
    if (payment.providerReference !== attempt.providerReference) {
      return payment;
    }
    if (payment.status === status) {
      if (status === PaymentStatus.CONFIRMED && payment.trip.status !== TripStatus.BOOKED) {
        throw new AppError("Trip status mismatch for already confirmed payment", 409);
      }
      return payment;
    }
  }
  if (payment.providerReference !== attempt.providerReference) {
    throw new AppError("Payment attempt is no longer current", 409);
  }

  try {
    return await prisma.$transaction(async (tx) =>
      finalizePaymentStatus(tx, attempt, status, payload.providerCallbackReference, payload.failureReason),
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === "P2002" || error.code === "P2034")
    ) {
      throw new AppError("Payment callback was already processed or conflicted; retry safely", 409);
    }
    throw error;
  }
}

export async function createTripPayment(tripId: string, currentUser: CurrentUser) {
  const trip = await verifyCustomerOrRepresentativeForTrip(tripId, currentUser);

  if (trip.status !== TripStatus.PAYMENT_PENDING) {
    throw new AppError("Payment may only be created for trips awaiting payment", 400);
  }
  const pendingCancellation = await prisma.cancellation.findUnique({
    where: { pendingTripId: tripId },
    select: { id: true },
  });
  if (pendingCancellation) {
    throw new AppError("Trip is pending cancellation review", 409);
  }

  const existingPayment = await prisma.payment.findUnique({
    where: { tripId },
    include: {
      attempts: {
        where: { status: PaymentAttemptStatus.PENDING },
        orderBy: { createdAt: "desc" },
        take: 1,
      },
    },
  });

  if (existingPayment) {
    if (existingPayment.status === PaymentStatus.CONFIRMED) {
      throw new AppError("Payment already exists for this trip", 409);
    }

    const currentAttempt = existingPayment.attempts[0];
    if (existingPayment.status === PaymentStatus.PENDING && currentAttempt) {
      if (currentAttempt.providerReference) {
        const { attempts: _attempts, ...payment } = existingPayment;
        return { payment, attempt: currentAttempt };
      }

      const providerReference = randomUUID();
      return prisma.$transaction(async (tx) => {
        const cancellation = await tx.cancellation.findUnique({
          where: { pendingTripId: tripId },
          select: { id: true },
        });
        if (cancellation) {
          throw new AppError("Trip is pending cancellation review", 409);
        }
        const [payment, attempt] = await Promise.all([
          tx.payment.update({
            where: { id: existingPayment.id },
            data: { providerReference },
          }),
          tx.paymentAttempt.update({
            where: { id: currentAttempt.id },
            data: { providerReference },
          }),
        ]);
        return { payment, attempt };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    }

    const providerReference = randomUUID();
    return prisma.$transaction(async (tx) => {
      const cancellation = await tx.cancellation.findUnique({
        where: { pendingTripId: tripId },
        select: { id: true },
      });
      if (cancellation) {
        throw new AppError("Trip is pending cancellation review", 409);
      }
      const payment = await tx.payment.update({
        where: { id: existingPayment.id },
        data: {
          amount: trip.bookingAmount,
          status: PaymentStatus.PENDING,
          providerReference,
          providerCallbackReference: null,
        },
      });
      const attempt = await tx.paymentAttempt.create({
        data: {
          tripId,
          paymentId: payment.id,
          amount: trip.bookingAmount,
          status: PaymentAttemptStatus.PENDING,
          providerReference,
        },
      });
      return { payment, attempt };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  }

  const customerId = trip.customerId;
  if (!customerId) {
    throw new AppError("Trip does not have an associated customer", 500);
  }

  const providerReference = randomUUID();
  return prisma.$transaction(async (tx) => {
    const cancellation = await tx.cancellation.findUnique({
      where: { pendingTripId: tripId },
      select: { id: true },
    });
    if (cancellation) {
      throw new AppError("Trip is pending cancellation review", 409);
    }
    const payment = await tx.payment.create({
      data: {
        tripId,
        customerId,
        amount: trip.bookingAmount,
        status: PaymentStatus.PENDING,
        providerReference,
      },
    });
    const attempt = await tx.paymentAttempt.create({
      data: {
        tripId,
        paymentId: payment.id,
        amount: trip.bookingAmount,
        status: PaymentAttemptStatus.PENDING,
        providerReference,
      },
    });
    return { payment, attempt };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function confirmTripPayment(
  paymentId: string,
  payload: { providerReference: string; providerCallbackReference?: string },
  currentUser: CurrentUser,
) {
  if (config.environment === "production" || config.paymentMode !== "mock") {
    throw new AppError(
      "Manual payment confirmation is available only in explicitly enabled mock mode outside production",
      403,
    );
  }

  const attempt = await prisma.paymentAttempt.findUnique({
    where: { providerReference: payload.providerReference },
    include: { payment: { include: { trip: true } } },
  });

  if (!attempt?.payment || attempt.paymentId !== paymentId) {
    throw new AppError("Payment attempt not found for this payment", 404);
  }

  await verifyCustomerOrRepresentativeForTrip(attempt.tripId, currentUser);
  const callbackReference = payload.providerCallbackReference ?? `mock_${randomUUID()}`;

  try {
    return await prisma.$transaction(
      async (tx) => finalizePaymentStatus(tx, attempt, PaymentStatus.CONFIRMED, callbackReference),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === "P2002" || error.code === "P2034")
    ) {
      throw new AppError("Payment confirmation conflicted with another update; retry safely", 409);
    }
    throw error;
  }
}

export async function getPayment(paymentId: string, currentUser: CurrentUser) {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      trip: { include: { transportRequest: true } },
    },
  });

  if (!payment) {
    throw new AppError("Payment not found", 404);
  }

  if (currentUser.role === UserRole.CUSTOMER) {
    if (payment.customerId !== currentUser.userId) {
      throw new AppError("Forbidden", 403);
    }
    return payment;
  }

  if (currentUser.role === UserRole.AUTHORIZED_REPRESENTATIVE) {
    const customerId = payment.trip.customerId;
    const authorized =
      payment.trip.transportRequest.authorizedRepresentativeId === currentUser.userId ||
      (customerId !== null &&
        (await isActiveRepresentativeForCustomer(customerId, currentUser.userId)));
    if (!authorized) {
      throw new AppError("Forbidden", 403);
    }
    return payment;
  }

  if (currentUser.role === UserRole.ADMIN) {
    return payment;
  }

  throw new AppError("Unauthorized", 401);
}

export async function getTripPayment(tripId: string, currentUser: CurrentUser) {
  const trip = await verifyCustomerOrRepresentativeForTrip(tripId, currentUser);

  const payment = await prisma.payment.findUnique({
    where: { tripId },
  });

  if (!payment) {
    throw new AppError("Payment not found", 404);
  }

  return payment;
}
