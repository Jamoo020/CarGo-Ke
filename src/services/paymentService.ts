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
  MpesaInitiationStatus,
} from "@prisma/client";
import { initializeTripWalletTx } from "./walletService";
import { config } from "../config";
import { calculateCarGoFee, toCents } from "../lib/money";
import {
  initiateStkPush,
  normalizeMpesaPhoneNumber,
  queryStkPushStatus,
  roundMpesaAmount,
} from "./darajaClient";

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
type PaymentRecord = Prisma.PaymentGetPayload<{}>;
type PaymentAttemptRecord = Prisma.PaymentAttemptGetPayload<{}>;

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
  providerReceivedAmountCents?: number,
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
    const receivedAmountCents = providerReceivedAmountCents ?? toCents(payment.amount);
    if (!Number.isSafeInteger(receivedAmountCents) || receivedAmountCents <= 0) {
      throw new AppError("Provider payment amount is invalid", 400);
    }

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
        amountCents: receivedAmountCents,
        direction: LedgerDirection.INFLOW,
        description: "Customer booking payment received",
        referenceId: payment.id,
        idempotencyKey: `payment:${payment.id}:received`,
      },
    });
    const roundingDifferenceCents = receivedAmountCents - toCents(payment.amount);
    if (roundingDifferenceCents !== 0) {
      await tx.ledgerEntry.create({
        data: {
          tripId: payment.tripId,
          eventType: LedgerEventType.PLATFORM_ROUNDING_ADJUSTMENT,
          amountCents: Math.abs(roundingDifferenceCents),
          direction: roundingDifferenceCents > 0 ? LedgerDirection.OUTFLOW : LedgerDirection.INFLOW,
          description: "Platform absorbs M-Pesa whole-shilling rounding",
          referenceId: payment.id,
          idempotencyKey: `payment:${payment.id}:mpesa-rounding`,
        },
      });
    }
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function getStkMetadataValue(metadata: unknown, name: string): unknown {
  const record = asRecord(metadata);
  const items = record?.Item;
  if (!Array.isArray(items)) {
    return undefined;
  }
  const match = items.map(asRecord).find((item) => item?.Name === name);
  return match?.Value;
}

async function processMpesaCallback(payload: unknown, allowMock: boolean) {
  if (
    config.paymentMode !== "live" &&
    !(
      allowMock &&
      config.paymentMode === "mock" &&
      (config.environment !== "production" || config.allowMockPaymentsInProduction)
    )
  ) {
    throw new AppError("Daraja callbacks are disabled in mock payment mode", 403);
  }

  const callback = asRecord(payload);
  if (!callback) {
    throw new AppError("Invalid M-Pesa callback payload", 400);
  }
  const checkoutRequestId = callback?.CheckoutRequestID;
  const merchantRequestId = callback?.MerchantRequestID;
  const rawResultCode = callback?.ResultCode;
  const resultCode =
    (typeof rawResultCode === "number" ||
      (typeof rawResultCode === "string" && rawResultCode.trim() !== ""))
      ? Number(rawResultCode)
      : Number.NaN;
  const resultDescription =
    typeof callback?.ResultDesc === "string" && callback.ResultDesc.trim()
      ? callback.ResultDesc.trim()
      : "M-Pesa transaction failed";

  if (
    typeof checkoutRequestId !== "string" ||
    !checkoutRequestId.trim() ||
    typeof merchantRequestId !== "string" ||
    !merchantRequestId.trim() ||
    !Number.isSafeInteger(resultCode)
  ) {
    throw new AppError("Invalid M-Pesa callback payload", 400);
  }

  const attempt = await prisma.paymentAttempt.findUnique({
    where: { mpesaCheckoutRequestId: checkoutRequestId },
    include: { payment: { include: { trip: true } } },
  });
  if (!attempt?.payment || !attempt.mpesaMerchantRequestId) {
    throw new AppError("M-Pesa payment attempt not found", 404);
  }
  if (merchantRequestId !== attempt.mpesaMerchantRequestId) {
    throw new AppError("M-Pesa merchant request reference mismatch", 400);
  }

  const isSuccessful = resultCode === 0;
  let receiptNumber: string | undefined;
  if (isSuccessful) {
    const callbackAmount = Number(getStkMetadataValue(callback.CallbackMetadata, "Amount"));
    const callbackPhoneValue = getStkMetadataValue(callback.CallbackMetadata, "PhoneNumber");
    const callbackPhone =
      typeof callbackPhoneValue === "number" || typeof callbackPhoneValue === "string"
        ? normalizeMpesaPhoneNumber(String(callbackPhoneValue))
        : "";
    const callbackReceipt = getStkMetadataValue(callback.CallbackMetadata, "MpesaReceiptNumber");

    if (
      !Number.isSafeInteger(callbackAmount) ||
      attempt.mpesaAmount === null ||
      callbackAmount !== attempt.mpesaAmount ||
      !attempt.payerPhone ||
      callbackPhone !== attempt.payerPhone ||
      typeof callbackReceipt !== "string" ||
      !callbackReceipt.trim()
    ) {
      throw new AppError("M-Pesa callback amount, phone, or receipt does not match the attempt", 400);
    }
    receiptNumber = callbackReceipt.trim();

    if (
      attempt.status === PaymentAttemptStatus.SUCCESS &&
      attempt.payment.status === PaymentStatus.CONFIRMED &&
      attempt.providerCallbackReference === receiptNumber
    ) {
      return attempt.payment;
    }
  } else if (
    attempt.status === PaymentAttemptStatus.FAILED &&
    attempt.payment.status === PaymentStatus.FAILED &&
    attempt.failureReason === resultDescription
  ) {
    return attempt.payment;
  }

  if (
    attempt.status !== PaymentAttemptStatus.PENDING ||
    attempt.mpesaInitiationStatus !== MpesaInitiationStatus.SUBMITTED ||
    attempt.mpesaAmount === null
  ) {
    throw new AppError("M-Pesa payment attempt is not awaiting a callback", 409);
  }
  const settledMpesaAmount = attempt.mpesaAmount;

  const providerStatus = await queryStkPushStatus(checkoutRequestId);
  if (
    providerStatus.checkoutRequestId !== checkoutRequestId ||
    (providerStatus.merchantRequestId &&
      providerStatus.merchantRequestId !== attempt.mpesaMerchantRequestId) ||
    providerStatus.resultCode !== resultCode
  ) {
    throw new AppError("M-Pesa status query did not confirm the callback result", 409);
  }

  try {
    return await prisma.$transaction(
      (tx) =>
        finalizePaymentStatus(
          tx,
          attempt,
          isSuccessful ? PaymentStatus.CONFIRMED : PaymentStatus.FAILED,
          receiptNumber,
          isSuccessful ? undefined : resultDescription,
          isSuccessful ? settledMpesaAmount * 100 : undefined,
        ),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === "P2002" || error.code === "P2034")
    ) {
      const currentAttempt = await prisma.paymentAttempt.findUnique({
        where: { id: attempt.id },
        include: { payment: { include: { trip: true } } },
      });
      if (
        currentAttempt?.payment &&
        currentAttempt.status === (isSuccessful ? PaymentAttemptStatus.SUCCESS : PaymentAttemptStatus.FAILED) &&
        currentAttempt.payment.status === (isSuccessful ? PaymentStatus.CONFIRMED : PaymentStatus.FAILED) &&
        (isSuccessful
          ? currentAttempt.providerCallbackReference === receiptNumber
          : currentAttempt.failureReason === resultDescription)
      ) {
        return currentAttempt.payment;
      }
      throw new AppError("M-Pesa callback conflicted with another payment update", 409);
    }
    throw error;
  }
}

export async function handleMpesaCallback(payload: unknown) {
  return processMpesaCallback(payload, false);
}

export async function simulateMockMpesaSuccess(paymentId: string, currentUser: CurrentUser) {
  if (
    config.paymentMode !== "mock" ||
    (config.environment === "production" && !config.allowMockPaymentsInProduction)
  ) {
    throw new AppError("Mock M-Pesa simulation is disabled in production unless explicitly enabled", 403);
  }

  const payment = await getPayment(paymentId, currentUser);
  const attempt = await prisma.paymentAttempt.findFirst({
    where: {
      paymentId: payment.id,
      status: PaymentAttemptStatus.PENDING,
    },
    orderBy: { createdAt: "desc" },
  });
  if (
    !attempt ||
    attempt.mpesaInitiationStatus !== MpesaInitiationStatus.SUBMITTED ||
    !attempt.mpesaCheckoutRequestId ||
    !attempt.mpesaMerchantRequestId ||
    attempt.mpesaAmount === null ||
    !attempt.payerPhone
  ) {
    throw new AppError("No pending M-Pesa attempt is available to simulate", 409);
  }

  return processMpesaCallback({
    CheckoutRequestID: attempt.mpesaCheckoutRequestId,
    MerchantRequestID: attempt.mpesaMerchantRequestId,
    ResultCode: 0,
    ResultDesc: "Mock M-Pesa payment completed",
    CallbackMetadata: {
      Item: [
        { Name: "Amount", Value: attempt.mpesaAmount },
        { Name: "MpesaReceiptNumber", Value: `MOCK-${randomUUID()}` },
        { Name: "PhoneNumber", Value: Number(attempt.payerPhone) },
      ],
    },
  }, true);
}

async function initiatePaymentAttempt(
  payment: PaymentRecord,
  attempt: PaymentAttemptRecord,
  payerPhone: string,
) {
  const normalizedPhone = normalizeMpesaPhoneNumber(payerPhone);
  const initiationStatus = attempt.mpesaInitiationStatus ?? MpesaInitiationStatus.NOT_STARTED;

  if (initiationStatus === MpesaInitiationStatus.SUBMITTED) {
    if (!attempt.mpesaCheckoutRequestId || attempt.payerPhone !== normalizedPhone) {
      throw new AppError("Payment attempt is already submitted with different details", 409);
    }
    return { payment, attempt };
  }
  if (initiationStatus !== MpesaInitiationStatus.NOT_STARTED) {
    throw new AppError("Payment initiation is already in progress or requires reconciliation", 409);
  }

  const amount = roundMpesaAmount(Number(attempt.amount));
  const claim = await prisma.paymentAttempt.updateMany({
    where: {
      id: attempt.id,
      status: PaymentAttemptStatus.PENDING,
      mpesaInitiationStatus: MpesaInitiationStatus.NOT_STARTED,
    },
    data: {
      payerPhone: normalizedPhone,
      mpesaAmount: amount,
      mpesaInitiationStatus: MpesaInitiationStatus.SUBMITTING,
    },
  });
  if (claim.count !== 1) {
    throw new AppError("Payment initiation is already in progress; refresh payment status", 409);
  }

  try {
    const result = await initiateStkPush({
      amount: Number(attempt.amount),
      phoneNumber: normalizedPhone,
      accountReference: attempt.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12),
      transactionDescription: "Vehicle transport payment",
    });
    if (result.amount !== amount) {
      throw new AppError("Daraja amount did not match the reserved payment amount", 502);
    }

    const updateData = {
      mpesaCheckoutRequestId: result.checkoutRequestId,
      mpesaMerchantRequestId: result.merchantRequestId,
      mpesaAmount: result.amount,
      mpesaInitiationStatus: MpesaInitiationStatus.SUBMITTED,
      payerPhone: normalizedPhone,
    };
    await prisma.paymentAttempt.update({
      where: { id: attempt.id },
      data: updateData,
    });
    const updatedAttempt = { ...attempt, ...updateData };
    return { payment, attempt: updatedAttempt };
  } catch (error) {
    await prisma.paymentAttempt.updateMany({
      where: {
        id: attempt.id,
        status: PaymentAttemptStatus.PENDING,
        mpesaInitiationStatus: MpesaInitiationStatus.SUBMITTING,
      },
      data: { mpesaInitiationStatus: MpesaInitiationStatus.UNKNOWN },
    });
    throw error;
  }
}

export async function createTripPayment(
  tripId: string,
  currentUser: CurrentUser,
  payload: { payerPhone: string },
) {
  if (!payload || typeof payload.payerPhone !== "string" || !payload.payerPhone.trim()) {
    throw new AppError("payerPhone is required", 400);
  }
  const payerPhone = normalizeMpesaPhoneNumber(payload.payerPhone);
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
        return initiatePaymentAttempt(payment, currentAttempt, payerPhone);
      }

      const providerReference = randomUUID();
      const result = await prisma.$transaction(async (tx) => {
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
      return initiatePaymentAttempt(result.payment, result.attempt, payerPhone);
    }

    const providerReference = randomUUID();
    const result = await prisma.$transaction(async (tx) => {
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
    return initiatePaymentAttempt(result.payment, result.attempt, payerPhone);
  }

  const customerId = trip.customerId;
  if (!customerId) {
    throw new AppError("Trip does not have an associated customer", 500);
  }

  const providerReference = randomUUID();
  const result = await prisma.$transaction(async (tx) => {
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
  return initiatePaymentAttempt(result.payment, result.attempt, payerPhone);
}

export async function confirmTripPayment(
  paymentId: string,
  payload: { providerReference: string; providerCallbackReference?: string },
  currentUser: CurrentUser,
) {
  if (
    config.paymentMode !== "mock" ||
    (config.environment === "production" && !config.allowMockPaymentsInProduction)
  ) {
    throw new AppError(
      "Manual payment confirmation is disabled in production unless mock payments are explicitly enabled",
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
