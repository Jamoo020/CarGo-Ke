"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveMockPaymentStatus = resolveMockPaymentStatus;
exports.processProviderPaymentCallback = processProviderPaymentCallback;
exports.handleMpesaCallback = handleMpesaCallback;
exports.simulateMockMpesaSuccess = simulateMockMpesaSuccess;
exports.createTripPayment = createTripPayment;
exports.confirmTripPayment = confirmTripPayment;
exports.getPayment = getPayment;
exports.getTripPayment = getTripPayment;
const node_crypto_1 = require("node:crypto");
const client_1 = require("@prisma/client");
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_2 = require("@prisma/client");
const walletService_1 = require("./walletService");
const config_1 = require("../config");
const money_1 = require("../lib/money");
const darajaClient_1 = require("./darajaClient");
async function isActiveRepresentativeForCustomer(customerId, representativeId) {
    const link = await db_1.prisma.customerRepresentative.findFirst({
        where: {
            customerId,
            representativeId,
            status: "ACTIVE",
            revokedAt: null,
        },
    });
    return Boolean(link);
}
async function verifyCustomerOrRepresentativeForTrip(tripId, currentUser) {
    const trip = await db_1.prisma.trip.findUnique({
        where: { id: tripId },
        include: { transportRequest: true },
    });
    if (!trip) {
        throw new AppError_1.AppError("Trip not found", 404);
    }
    if (currentUser.role === client_2.UserRole.CUSTOMER) {
        if (trip.customerId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return trip;
    }
    if (currentUser.role === client_2.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const transportRequest = trip.transportRequest;
        const authorized = transportRequest.authorizedRepresentativeId === currentUser.userId ||
            (await isActiveRepresentativeForCustomer(transportRequest.customerId, currentUser.userId));
        if (!authorized) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return trip;
    }
    if (currentUser.role === client_2.UserRole.ADMIN) {
        return trip;
    }
    throw new AppError_1.AppError("Forbidden", 403);
}
function parseProviderPaymentStatus(status) {
    const normalized = status.trim().toLowerCase();
    if (["confirmed", "paid", "success", "completed", "succeeded"].includes(normalized)) {
        return client_2.PaymentStatus.CONFIRMED;
    }
    if (["failed", "failure", "rejected", "declined", "cancelled", "canceled", "error"].includes(normalized)) {
        return client_2.PaymentStatus.FAILED;
    }
    return null;
}
function resolveMockPaymentStatus(providerReference) {
    const normalized = (providerReference ?? "mock_success").trim().toLowerCase();
    if (normalized.includes("fail") || normalized.includes("error") || normalized.includes("decline")) {
        return client_2.PaymentStatus.FAILED;
    }
    return client_2.PaymentStatus.CONFIRMED;
}
async function finalizePaymentStatus(tx, attempt, status, callbackReference, failureReason, providerReceivedAmountCents) {
    const payment = attempt.payment;
    if (!payment || !attempt.providerReference || payment.providerReference !== attempt.providerReference) {
        throw new AppError_1.AppError("Payment attempt is not the current attempt for this payment", 409);
    }
    const attemptStatus = status === client_2.PaymentStatus.CONFIRMED
        ? client_2.PaymentAttemptStatus.SUCCESS
        : client_2.PaymentAttemptStatus.FAILED;
    if (attempt.status === attemptStatus && payment.status === status) {
        if (status === client_2.PaymentStatus.CONFIRMED && payment.trip.status !== client_2.TripStatus.BOOKED) {
            throw new AppError_1.AppError("Trip status mismatch for already confirmed payment", 409);
        }
        return payment;
    }
    if (attempt.status !== client_2.PaymentAttemptStatus.PENDING || payment.status !== client_2.PaymentStatus.PENDING) {
        throw new AppError_1.AppError("Payment attempt is no longer pending", 409);
    }
    if (status === client_2.PaymentStatus.FAILED) {
        const attemptUpdate = await tx.paymentAttempt.updateMany({
            where: { id: attempt.id, status: client_2.PaymentAttemptStatus.PENDING },
            data: {
                status: client_2.PaymentAttemptStatus.FAILED,
                providerCallbackReference: callbackReference ?? attempt.providerCallbackReference,
                failureReason: failureReason ?? null,
            },
        });
        const update = await tx.payment.updateMany({
            where: {
                id: payment.id,
                status: client_2.PaymentStatus.PENDING,
                providerReference: attempt.providerReference,
            },
            data: {
                status: client_2.PaymentStatus.FAILED,
                providerCallbackReference: callbackReference ?? payment.providerCallbackReference,
            },
        });
        if (attemptUpdate.count !== 1 || update.count !== 1) {
            throw new AppError_1.AppError("Payment status changed while processing the callback", 409);
        }
        const updated = await tx.payment.findUnique({ where: { id: payment.id }, include: { trip: true } });
        if (!updated)
            throw new AppError_1.AppError("Payment not found", 404);
        return updated;
    }
    if (status === client_2.PaymentStatus.CONFIRMED) {
        const receivedAmountCents = providerReceivedAmountCents ?? (0, money_1.toCents)(payment.amount);
        if (!Number.isSafeInteger(receivedAmountCents) || receivedAmountCents <= 0) {
            throw new AppError_1.AppError("Provider payment amount is invalid", 400);
        }
        if (payment.trip.status !== client_2.TripStatus.PAYMENT_PENDING) {
            throw new AppError_1.AppError("Trip is not awaiting payment confirmation", 400);
        }
        const pendingCancellation = await tx.cancellation.findUnique({
            where: { pendingTripId: payment.tripId },
            select: { id: true },
        });
        if (pendingCancellation) {
            throw new AppError_1.AppError("Trip is pending cancellation review", 409);
        }
        const attemptUpdate = await tx.paymentAttempt.updateMany({
            where: { id: attempt.id, status: client_2.PaymentAttemptStatus.PENDING },
            data: {
                status: client_2.PaymentAttemptStatus.SUCCESS,
                providerCallbackReference: callbackReference ?? attempt.providerCallbackReference,
                failureReason: null,
            },
        });
        const paymentUpdate = await tx.payment.updateMany({
            where: {
                id: payment.id,
                status: client_2.PaymentStatus.PENDING,
                providerReference: attempt.providerReference,
            },
            data: {
                status: client_2.PaymentStatus.CONFIRMED,
                providerCallbackReference: callbackReference ?? payment.providerCallbackReference,
            },
        });
        if (attemptUpdate.count !== 1 || paymentUpdate.count !== 1) {
            throw new AppError_1.AppError("Payment status changed while processing the callback", 409);
        }
        const tripUpdate = await tx.trip.updateMany({
            where: { id: payment.tripId, status: client_2.TripStatus.PAYMENT_PENDING },
            data: { status: client_2.TripStatus.BOOKED },
        });
        if (tripUpdate.count !== 1) {
            throw new AppError_1.AppError("Trip is no longer awaiting payment confirmation", 409);
        }
        await tx.transportRequest.update({
            where: { id: payment.trip.transportRequestId },
            data: { status: client_2.TripStatus.BOOKED },
        });
        const cargoFee = (0, money_1.calculateCarGoFee)(payment.trip.driverFee, payment.trip.fuelBudget ?? 0);
        await tx.ledgerEntry.create({
            data: {
                tripId: payment.tripId,
                eventType: client_2.LedgerEventType.PAYMENT_RECEIVED,
                amountCents: receivedAmountCents,
                direction: client_2.LedgerDirection.INFLOW,
                description: "Customer booking payment received",
                referenceId: payment.id,
                idempotencyKey: `payment:${payment.id}:received`,
            },
        });
        const roundingDifferenceCents = receivedAmountCents - (0, money_1.toCents)(payment.amount);
        if (roundingDifferenceCents !== 0) {
            await tx.ledgerEntry.create({
                data: {
                    tripId: payment.tripId,
                    eventType: client_2.LedgerEventType.PLATFORM_ROUNDING_ADJUSTMENT,
                    amountCents: Math.abs(roundingDifferenceCents),
                    direction: roundingDifferenceCents > 0 ? client_2.LedgerDirection.OUTFLOW : client_2.LedgerDirection.INFLOW,
                    description: "Platform absorbs M-Pesa whole-shilling rounding",
                    referenceId: payment.id,
                    idempotencyKey: `payment:${payment.id}:mpesa-rounding`,
                },
            });
        }
        await tx.ledgerEntry.create({
            data: {
                tripId: payment.tripId,
                eventType: client_2.LedgerEventType.CARGO_FEE_COLLECTED,
                amountCents: cargoFee.carGoFeeCents,
                direction: client_2.LedgerDirection.OUTFLOW,
                description: "7% CarGo fee collected",
                referenceId: payment.id,
                idempotencyKey: `payment:${payment.id}:cargo-fee`,
            },
        });
        await (0, walletService_1.initializeTripWalletTx)(tx, payment.id);
        const updatedPayment = await tx.payment.findUnique({ where: { id: payment.id }, include: { trip: true } });
        if (!updatedPayment)
            throw new AppError_1.AppError("Payment not found", 404);
        return updatedPayment;
    }
    throw new AppError_1.AppError("Unsupported payment status", 400);
}
async function processProviderPaymentCallback(payload) {
    if (!payload ||
        typeof payload.providerReference !== "string" ||
        !payload.providerReference.trim() ||
        typeof payload.status !== "string" ||
        typeof payload.currency !== "string" ||
        (payload.providerCallbackReference !== undefined && typeof payload.providerCallbackReference !== "string") ||
        (payload.failureReason !== undefined && typeof payload.failureReason !== "string")) {
        throw new AppError_1.AppError("Invalid payment callback payload", 400);
    }
    if (payload.currency !== config_1.config.paymentProviderCurrency) {
        throw new AppError_1.AppError("Invalid payment currency", 400);
    }
    if (typeof payload.amount !== "number" || Number.isNaN(payload.amount) || payload.amount <= 0) {
        throw new AppError_1.AppError("Invalid payment amount", 400);
    }
    const status = parseProviderPaymentStatus(payload.status);
    if (!status) {
        throw new AppError_1.AppError("Unsupported payment status", 400);
    }
    const attempt = await db_1.prisma.paymentAttempt.findUnique({
        where: { providerReference: payload.providerReference },
        include: { payment: { include: { trip: true } } },
    });
    if (!attempt?.payment) {
        throw new AppError_1.AppError("Payment attempt not found", 404);
    }
    const payment = attempt.payment;
    if (payload.paymentId && payload.paymentId !== payment.id) {
        throw new AppError_1.AppError("Payment reference mismatch", 400);
    }
    if (payload.tripId && payload.tripId !== payment.tripId) {
        throw new AppError_1.AppError("Payment trip mismatch", 400);
    }
    if (payload.providerReference !== attempt.providerReference) {
        throw new AppError_1.AppError("Provider reference mismatch", 400);
    }
    if ((0, money_1.toCents)(payload.amount) !== (0, money_1.toCents)(attempt.amount) ||
        (0, money_1.toCents)(payload.amount) !== (0, money_1.toCents)(payment.amount)) {
        throw new AppError_1.AppError("Payment amount mismatch", 400);
    }
    const attemptStatus = status === client_2.PaymentStatus.CONFIRMED
        ? client_2.PaymentAttemptStatus.SUCCESS
        : client_2.PaymentAttemptStatus.FAILED;
    if (attempt.status === attemptStatus) {
        if (payment.providerReference !== attempt.providerReference) {
            return payment;
        }
        if (payment.status === status) {
            if (status === client_2.PaymentStatus.CONFIRMED && payment.trip.status !== client_2.TripStatus.BOOKED) {
                throw new AppError_1.AppError("Trip status mismatch for already confirmed payment", 409);
            }
            return payment;
        }
    }
    if (payment.providerReference !== attempt.providerReference) {
        throw new AppError_1.AppError("Payment attempt is no longer current", 409);
    }
    try {
        return await db_1.prisma.$transaction(async (tx) => finalizePaymentStatus(tx, attempt, status, payload.providerCallbackReference, payload.failureReason), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
            (error.code === "P2002" || error.code === "P2034")) {
            throw new AppError_1.AppError("Payment callback was already processed or conflicted; retry safely", 409);
        }
        throw error;
    }
}
function asRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value
        : null;
}
function getStkMetadataValue(metadata, name) {
    const record = asRecord(metadata);
    const items = record?.Item;
    if (!Array.isArray(items)) {
        return undefined;
    }
    const match = items.map(asRecord).find((item) => item?.Name === name);
    return match?.Value;
}
async function processMpesaCallback(payload, allowMock) {
    if (config_1.config.paymentMode !== "live" &&
        !(allowMock &&
            config_1.config.paymentMode === "mock" &&
            (config_1.config.environment !== "production" || config_1.config.allowMockPaymentsInProduction))) {
        throw new AppError_1.AppError("Daraja callbacks are disabled in mock payment mode", 403);
    }
    const callback = asRecord(payload);
    if (!callback) {
        throw new AppError_1.AppError("Invalid M-Pesa callback payload", 400);
    }
    const checkoutRequestId = callback?.CheckoutRequestID;
    const merchantRequestId = callback?.MerchantRequestID;
    const rawResultCode = callback?.ResultCode;
    const resultCode = (typeof rawResultCode === "number" ||
        (typeof rawResultCode === "string" && rawResultCode.trim() !== ""))
        ? Number(rawResultCode)
        : Number.NaN;
    const resultDescription = typeof callback?.ResultDesc === "string" && callback.ResultDesc.trim()
        ? callback.ResultDesc.trim()
        : "M-Pesa transaction failed";
    if (typeof checkoutRequestId !== "string" ||
        !checkoutRequestId.trim() ||
        typeof merchantRequestId !== "string" ||
        !merchantRequestId.trim() ||
        !Number.isSafeInteger(resultCode)) {
        throw new AppError_1.AppError("Invalid M-Pesa callback payload", 400);
    }
    const attempt = await db_1.prisma.paymentAttempt.findUnique({
        where: { mpesaCheckoutRequestId: checkoutRequestId },
        include: { payment: { include: { trip: true } } },
    });
    if (!attempt?.payment || !attempt.mpesaMerchantRequestId) {
        throw new AppError_1.AppError("M-Pesa payment attempt not found", 404);
    }
    if (merchantRequestId !== attempt.mpesaMerchantRequestId) {
        throw new AppError_1.AppError("M-Pesa merchant request reference mismatch", 400);
    }
    const isSuccessful = resultCode === 0;
    let receiptNumber;
    if (isSuccessful) {
        const callbackAmount = Number(getStkMetadataValue(callback.CallbackMetadata, "Amount"));
        const callbackPhoneValue = getStkMetadataValue(callback.CallbackMetadata, "PhoneNumber");
        const callbackPhone = typeof callbackPhoneValue === "number" || typeof callbackPhoneValue === "string"
            ? (0, darajaClient_1.normalizeMpesaPhoneNumber)(String(callbackPhoneValue))
            : "";
        const callbackReceipt = getStkMetadataValue(callback.CallbackMetadata, "MpesaReceiptNumber");
        if (!Number.isSafeInteger(callbackAmount) ||
            attempt.mpesaAmount === null ||
            callbackAmount !== attempt.mpesaAmount ||
            !attempt.payerPhone ||
            callbackPhone !== attempt.payerPhone ||
            typeof callbackReceipt !== "string" ||
            !callbackReceipt.trim()) {
            throw new AppError_1.AppError("M-Pesa callback amount, phone, or receipt does not match the attempt", 400);
        }
        receiptNumber = callbackReceipt.trim();
        if (attempt.status === client_2.PaymentAttemptStatus.SUCCESS &&
            attempt.payment.status === client_2.PaymentStatus.CONFIRMED &&
            attempt.providerCallbackReference === receiptNumber) {
            return attempt.payment;
        }
    }
    else if (attempt.status === client_2.PaymentAttemptStatus.FAILED &&
        attempt.payment.status === client_2.PaymentStatus.FAILED &&
        attempt.failureReason === resultDescription) {
        return attempt.payment;
    }
    if (attempt.status !== client_2.PaymentAttemptStatus.PENDING ||
        attempt.mpesaInitiationStatus !== client_2.MpesaInitiationStatus.SUBMITTED ||
        attempt.mpesaAmount === null) {
        throw new AppError_1.AppError("M-Pesa payment attempt is not awaiting a callback", 409);
    }
    const settledMpesaAmount = attempt.mpesaAmount;
    const providerStatus = await (0, darajaClient_1.queryStkPushStatus)(checkoutRequestId);
    if (providerStatus.checkoutRequestId !== checkoutRequestId ||
        (providerStatus.merchantRequestId &&
            providerStatus.merchantRequestId !== attempt.mpesaMerchantRequestId) ||
        providerStatus.resultCode !== resultCode) {
        throw new AppError_1.AppError("M-Pesa status query did not confirm the callback result", 409);
    }
    try {
        return await db_1.prisma.$transaction((tx) => finalizePaymentStatus(tx, attempt, isSuccessful ? client_2.PaymentStatus.CONFIRMED : client_2.PaymentStatus.FAILED, receiptNumber, isSuccessful ? undefined : resultDescription, isSuccessful ? settledMpesaAmount * 100 : undefined), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
            (error.code === "P2002" || error.code === "P2034")) {
            const currentAttempt = await db_1.prisma.paymentAttempt.findUnique({
                where: { id: attempt.id },
                include: { payment: { include: { trip: true } } },
            });
            if (currentAttempt?.payment &&
                currentAttempt.status === (isSuccessful ? client_2.PaymentAttemptStatus.SUCCESS : client_2.PaymentAttemptStatus.FAILED) &&
                currentAttempt.payment.status === (isSuccessful ? client_2.PaymentStatus.CONFIRMED : client_2.PaymentStatus.FAILED) &&
                (isSuccessful
                    ? currentAttempt.providerCallbackReference === receiptNumber
                    : currentAttempt.failureReason === resultDescription)) {
                return currentAttempt.payment;
            }
            throw new AppError_1.AppError("M-Pesa callback conflicted with another payment update", 409);
        }
        throw error;
    }
}
async function handleMpesaCallback(payload) {
    return processMpesaCallback(payload, false);
}
async function simulateMockMpesaSuccess(paymentId, currentUser) {
    if (config_1.config.paymentMode !== "mock" ||
        (config_1.config.environment === "production" && !config_1.config.allowMockPaymentsInProduction)) {
        throw new AppError_1.AppError("Mock M-Pesa simulation is disabled in production unless explicitly enabled", 403);
    }
    const payment = await getPayment(paymentId, currentUser);
    const attempt = await db_1.prisma.paymentAttempt.findFirst({
        where: {
            paymentId: payment.id,
            status: client_2.PaymentAttemptStatus.PENDING,
        },
        orderBy: { createdAt: "desc" },
    });
    if (!attempt ||
        attempt.mpesaInitiationStatus !== client_2.MpesaInitiationStatus.SUBMITTED ||
        !attempt.mpesaCheckoutRequestId ||
        !attempt.mpesaMerchantRequestId ||
        attempt.mpesaAmount === null ||
        !attempt.payerPhone) {
        throw new AppError_1.AppError("No pending M-Pesa attempt is available to simulate", 409);
    }
    return processMpesaCallback({
        CheckoutRequestID: attempt.mpesaCheckoutRequestId,
        MerchantRequestID: attempt.mpesaMerchantRequestId,
        ResultCode: 0,
        ResultDesc: "Mock M-Pesa payment completed",
        CallbackMetadata: {
            Item: [
                { Name: "Amount", Value: attempt.mpesaAmount },
                { Name: "MpesaReceiptNumber", Value: `MOCK-${(0, node_crypto_1.randomUUID)()}` },
                { Name: "PhoneNumber", Value: Number(attempt.payerPhone) },
            ],
        },
    }, true);
}
async function initiatePaymentAttempt(payment, attempt, payerPhone) {
    const normalizedPhone = (0, darajaClient_1.normalizeMpesaPhoneNumber)(payerPhone);
    const initiationStatus = attempt.mpesaInitiationStatus ?? client_2.MpesaInitiationStatus.NOT_STARTED;
    if (initiationStatus === client_2.MpesaInitiationStatus.SUBMITTED) {
        if (!attempt.mpesaCheckoutRequestId || attempt.payerPhone !== normalizedPhone) {
            throw new AppError_1.AppError("Payment attempt is already submitted with different details", 409);
        }
        return { payment, attempt };
    }
    if (initiationStatus !== client_2.MpesaInitiationStatus.NOT_STARTED) {
        throw new AppError_1.AppError("Payment initiation is already in progress or requires reconciliation", 409);
    }
    const amount = (0, darajaClient_1.roundMpesaAmount)(Number(attempt.amount));
    const claim = await db_1.prisma.paymentAttempt.updateMany({
        where: {
            id: attempt.id,
            status: client_2.PaymentAttemptStatus.PENDING,
            mpesaInitiationStatus: client_2.MpesaInitiationStatus.NOT_STARTED,
        },
        data: {
            payerPhone: normalizedPhone,
            mpesaAmount: amount,
            mpesaInitiationStatus: client_2.MpesaInitiationStatus.SUBMITTING,
        },
    });
    if (claim.count !== 1) {
        throw new AppError_1.AppError("Payment initiation is already in progress; refresh payment status", 409);
    }
    try {
        const result = await (0, darajaClient_1.initiateStkPush)({
            amount: Number(attempt.amount),
            phoneNumber: normalizedPhone,
            accountReference: attempt.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12),
            transactionDescription: "Vehicle transport payment",
        });
        if (result.amount !== amount) {
            throw new AppError_1.AppError("Daraja amount did not match the reserved payment amount", 502);
        }
        const updateData = {
            mpesaCheckoutRequestId: result.checkoutRequestId,
            mpesaMerchantRequestId: result.merchantRequestId,
            mpesaAmount: result.amount,
            mpesaInitiationStatus: client_2.MpesaInitiationStatus.SUBMITTED,
            payerPhone: normalizedPhone,
        };
        await db_1.prisma.paymentAttempt.update({
            where: { id: attempt.id },
            data: updateData,
        });
        const updatedAttempt = { ...attempt, ...updateData };
        return { payment, attempt: updatedAttempt };
    }
    catch (error) {
        await db_1.prisma.paymentAttempt.updateMany({
            where: {
                id: attempt.id,
                status: client_2.PaymentAttemptStatus.PENDING,
                mpesaInitiationStatus: client_2.MpesaInitiationStatus.SUBMITTING,
            },
            data: { mpesaInitiationStatus: client_2.MpesaInitiationStatus.UNKNOWN },
        });
        throw error;
    }
}
async function createTripPayment(tripId, currentUser, payload) {
    if (!payload || typeof payload.payerPhone !== "string" || !payload.payerPhone.trim()) {
        throw new AppError_1.AppError("payerPhone is required", 400);
    }
    const payerPhone = (0, darajaClient_1.normalizeMpesaPhoneNumber)(payload.payerPhone);
    const trip = await verifyCustomerOrRepresentativeForTrip(tripId, currentUser);
    if (trip.status !== client_2.TripStatus.PAYMENT_PENDING) {
        throw new AppError_1.AppError("Payment may only be created for trips awaiting payment", 400);
    }
    const pendingCancellation = await db_1.prisma.cancellation.findUnique({
        where: { pendingTripId: tripId },
        select: { id: true },
    });
    if (pendingCancellation) {
        throw new AppError_1.AppError("Trip is pending cancellation review", 409);
    }
    const existingPayment = await db_1.prisma.payment.findUnique({
        where: { tripId },
        include: {
            attempts: {
                where: { status: client_2.PaymentAttemptStatus.PENDING },
                orderBy: { createdAt: "desc" },
                take: 1,
            },
        },
    });
    if (existingPayment) {
        if (existingPayment.status === client_2.PaymentStatus.CONFIRMED) {
            throw new AppError_1.AppError("Payment already exists for this trip", 409);
        }
        const currentAttempt = existingPayment.attempts[0];
        if (existingPayment.status === client_2.PaymentStatus.PENDING && currentAttempt) {
            if (currentAttempt.providerReference) {
                const { attempts: _attempts, ...payment } = existingPayment;
                return initiatePaymentAttempt(payment, currentAttempt, payerPhone);
            }
            const providerReference = (0, node_crypto_1.randomUUID)();
            const result = await db_1.prisma.$transaction(async (tx) => {
                const cancellation = await tx.cancellation.findUnique({
                    where: { pendingTripId: tripId },
                    select: { id: true },
                });
                if (cancellation) {
                    throw new AppError_1.AppError("Trip is pending cancellation review", 409);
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
            }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
            return initiatePaymentAttempt(result.payment, result.attempt, payerPhone);
        }
        const providerReference = (0, node_crypto_1.randomUUID)();
        const result = await db_1.prisma.$transaction(async (tx) => {
            const cancellation = await tx.cancellation.findUnique({
                where: { pendingTripId: tripId },
                select: { id: true },
            });
            if (cancellation) {
                throw new AppError_1.AppError("Trip is pending cancellation review", 409);
            }
            const payment = await tx.payment.update({
                where: { id: existingPayment.id },
                data: {
                    amount: trip.bookingAmount,
                    status: client_2.PaymentStatus.PENDING,
                    providerReference,
                    providerCallbackReference: null,
                },
            });
            const attempt = await tx.paymentAttempt.create({
                data: {
                    tripId,
                    paymentId: payment.id,
                    amount: trip.bookingAmount,
                    status: client_2.PaymentAttemptStatus.PENDING,
                    providerReference,
                },
            });
            return { payment, attempt };
        }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
        return initiatePaymentAttempt(result.payment, result.attempt, payerPhone);
    }
    const customerId = trip.customerId;
    if (!customerId) {
        throw new AppError_1.AppError("Trip does not have an associated customer", 500);
    }
    const providerReference = (0, node_crypto_1.randomUUID)();
    const result = await db_1.prisma.$transaction(async (tx) => {
        const cancellation = await tx.cancellation.findUnique({
            where: { pendingTripId: tripId },
            select: { id: true },
        });
        if (cancellation) {
            throw new AppError_1.AppError("Trip is pending cancellation review", 409);
        }
        const payment = await tx.payment.create({
            data: {
                tripId,
                customerId,
                amount: trip.bookingAmount,
                status: client_2.PaymentStatus.PENDING,
                providerReference,
            },
        });
        const attempt = await tx.paymentAttempt.create({
            data: {
                tripId,
                paymentId: payment.id,
                amount: trip.bookingAmount,
                status: client_2.PaymentAttemptStatus.PENDING,
                providerReference,
            },
        });
        return { payment, attempt };
    }, { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    return initiatePaymentAttempt(result.payment, result.attempt, payerPhone);
}
async function confirmTripPayment(paymentId, payload, currentUser) {
    if (config_1.config.paymentMode !== "mock" ||
        (config_1.config.environment === "production" && !config_1.config.allowMockPaymentsInProduction)) {
        throw new AppError_1.AppError("Manual payment confirmation is disabled in production unless mock payments are explicitly enabled", 403);
    }
    const attempt = await db_1.prisma.paymentAttempt.findUnique({
        where: { providerReference: payload.providerReference },
        include: { payment: { include: { trip: true } } },
    });
    if (!attempt?.payment || attempt.paymentId !== paymentId) {
        throw new AppError_1.AppError("Payment attempt not found for this payment", 404);
    }
    await verifyCustomerOrRepresentativeForTrip(attempt.tripId, currentUser);
    const callbackReference = payload.providerCallbackReference ?? `mock_${(0, node_crypto_1.randomUUID)()}`;
    try {
        return await db_1.prisma.$transaction(async (tx) => finalizePaymentStatus(tx, attempt, client_2.PaymentStatus.CONFIRMED, callbackReference), { isolationLevel: client_1.Prisma.TransactionIsolationLevel.Serializable });
    }
    catch (error) {
        if (error instanceof client_1.Prisma.PrismaClientKnownRequestError &&
            (error.code === "P2002" || error.code === "P2034")) {
            throw new AppError_1.AppError("Payment confirmation conflicted with another update; retry safely", 409);
        }
        throw error;
    }
}
async function getPayment(paymentId, currentUser) {
    const payment = await db_1.prisma.payment.findUnique({
        where: { id: paymentId },
        include: {
            trip: { include: { transportRequest: true } },
        },
    });
    if (!payment) {
        throw new AppError_1.AppError("Payment not found", 404);
    }
    if (currentUser.role === client_2.UserRole.CUSTOMER) {
        if (payment.customerId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return payment;
    }
    if (currentUser.role === client_2.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const customerId = payment.trip.customerId;
        const authorized = payment.trip.transportRequest.authorizedRepresentativeId === currentUser.userId ||
            (customerId !== null &&
                (await isActiveRepresentativeForCustomer(customerId, currentUser.userId)));
        if (!authorized) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return payment;
    }
    if (currentUser.role === client_2.UserRole.ADMIN) {
        return payment;
    }
    throw new AppError_1.AppError("Unauthorized", 401);
}
async function getTripPayment(tripId, currentUser) {
    const trip = await verifyCustomerOrRepresentativeForTrip(tripId, currentUser);
    const payment = await db_1.prisma.payment.findUnique({
        where: { tripId },
    });
    if (!payment) {
        throw new AppError_1.AppError("Payment not found", 404);
    }
    return payment;
}
