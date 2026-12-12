"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.roundCurrency = roundCurrency;
exports.calculateTripFinancials = calculateTripFinancials;
exports.calculateDriverReleasePlan = calculateDriverReleasePlan;
exports.createDriverQuote = createDriverQuote;
exports.listQuotesForTransportRequest = listQuotesForTransportRequest;
exports.getQuoteById = getQuoteById;
exports.selectQuote = selectQuote;
exports.listMyQuotes = listMyQuotes;
const db_1 = require("../db");
const AppError_1 = require("../errors/AppError");
const client_1 = require("@prisma/client");
const money_1 = require("../lib/money");
const emailService_1 = require("./emailService");
const ACTIVE_REPRESENTATIVE_STATUS = "ACTIVE";
const DRIVER_VERIFIED_STATUS = true;
const QUOTE_STATUS_PENDING = "PENDING";
const QUOTE_STATUS_SELECTED = "SELECTED";
const QUOTE_STATUS_REJECTED = "REJECTED";
const ELIGIBLE_REQUEST_STATUSES = [client_1.TripStatus.REQUESTED, client_1.TripStatus.QUOTING];
const QUOTE_DRIVER_SELECT = {
    id: true,
    verified: true,
    verificationStatus: true,
    user: { select: { id: true, fullName: true, role: true } },
};
function roundCurrency(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}
function calculateTripFinancials(driverFee, fuelBudget = 0) {
    const driverFeeNumber = (0, money_1.toMoneyNumber)(driverFee);
    const fuelBudgetNumber = (0, money_1.toMoneyNumber)(fuelBudget);
    const normalizedDriverFee = Number.isFinite(driverFeeNumber) ? Math.max(0, driverFeeNumber) : 0;
    const normalizedFuelBudget = Number.isFinite(fuelBudgetNumber) ? Math.max(0, fuelBudgetNumber) : 0;
    const safeDriverFee = (0, money_1.toCents)(normalizedDriverFee);
    const safeFuelBudget = (0, money_1.toCents)(normalizedFuelBudget);
    const { subtotalCents, carGoFeeCents, bookingAmountCents } = (0, money_1.calculateCarGoFee)(normalizedDriverFee, normalizedFuelBudget);
    return {
        driverFee: (0, money_1.fromCents)(safeDriverFee),
        fuelBudget: (0, money_1.fromCents)(safeFuelBudget),
        carGoFee: (0, money_1.fromCents)(carGoFeeCents),
        subtotal: (0, money_1.fromCents)(subtotalCents),
        bookingAmount: (0, money_1.fromCents)(bookingAmountCents),
        totalDriverEntitlement: (0, money_1.fromCents)(safeDriverFee),
    };
}
function calculateDriverReleasePlan(driverFee, fuelBudget = 0) {
    const financials = calculateTripFinancials(driverFee, fuelBudget);
    const release = (0, money_1.calculateDriverRelease)(financials.driverFee);
    const firstRelease = (0, money_1.fromCents)(release.firstReleaseCents);
    const finalRelease = (0, money_1.fromCents)(release.finalReleaseCents);
    const totalDriverEntitlement = financials.totalDriverEntitlement;
    const totalRelease = (0, money_1.fromCents)(release.firstReleaseCents + release.finalReleaseCents);
    return {
        firstRelease,
        finalRelease,
        totalDriverEntitlement,
        totalRelease,
        fuelAllocation: financials.fuelBudget,
    };
}
async function isActiveRepresentativeForCustomer(customerId, representativeId) {
    const link = await db_1.prisma.customerRepresentative.findFirst({
        where: {
            customerId,
            representativeId,
            status: ACTIVE_REPRESENTATIVE_STATUS,
            revokedAt: null,
        },
    });
    return Boolean(link);
}
async function verifyRequestOwnershipForCustomerOrRepresentative(requestId, currentUser) {
    const request = await db_1.prisma.transportRequest.findUnique({
        where: { id: requestId },
    });
    if (!request) {
        throw new AppError_1.AppError("Transport request not found", 404);
    }
    if (currentUser.role === client_1.UserRole.CUSTOMER) {
        if (request.customerId !== currentUser.userId) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return request;
    }
    if (currentUser.role === client_1.UserRole.AUTHORIZED_REPRESENTATIVE) {
        const authorized = request.authorizedRepresentativeId === currentUser.userId ||
            (await isActiveRepresentativeForCustomer(request.customerId, currentUser.userId));
        if (!authorized) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return request;
    }
    if (currentUser.role === client_1.UserRole.ADMIN) {
        return request;
    }
    throw new AppError_1.AppError("Unauthorized", 401);
}
async function getDriverForCurrentUser(currentUser) {
    const driver = await db_1.prisma.driver.findUnique({
        where: { userId: currentUser.userId },
        include: { user: true },
    });
    if (!driver) {
        throw new AppError_1.AppError("Driver profile not found", 404);
    }
    if (!driver.verified || driver.verificationStatus !== client_1.DriverVerificationStatus.APPROVED) {
        throw new AppError_1.AppError("Your account is pending verification. You cannot submit quotes yet.", 403);
    }
    return driver;
}
async function createDriverQuote(transportRequestId, payload, currentUser) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers may submit quotations", 403);
    }
    const transportRequest = await db_1.prisma.transportRequest.findUnique({
        where: { id: transportRequestId },
        include: { customer: { select: { email: true } } },
    });
    if (!transportRequest) {
        throw new AppError_1.AppError("Transport request not found", 404);
    }
    if (!ELIGIBLE_REQUEST_STATUSES.includes(transportRequest.status)) {
        throw new AppError_1.AppError("Cannot submit a quotation for this transport request", 400);
    }
    if (transportRequest.status === client_1.TripStatus.CANCELLED) {
        throw new AppError_1.AppError("Cannot submit a quotation for a cancelled transport request", 400);
    }
    const driver = await getDriverForCurrentUser(currentUser);
    const normalizedFuelBudget = Number.isFinite(Number(payload.fuelBudget)) ? Number(payload.fuelBudget) : 0;
    if (normalizedFuelBudget < 0) {
        throw new AppError_1.AppError("fuelBudget must be a non-negative number", 400);
    }
    const existingQuote = await db_1.prisma.driverQuote.findFirst({
        where: {
            transportRequestId,
            driverId: driver.id,
        },
    });
    if (existingQuote) {
        throw new AppError_1.AppError("Driver has already submitted a quotation for this request", 409);
    }
    const quote = await db_1.prisma.$transaction(async (tx) => {
        const quote = await tx.driverQuote.create({
            data: {
                transportRequestId,
                driverId: driver.id,
                amount: Number(payload.amount),
                fuelBudget: normalizedFuelBudget,
                message: payload.message,
                status: QUOTE_STATUS_PENDING,
            },
        });
        if (transportRequest.status === client_1.TripStatus.REQUESTED) {
            await tx.transportRequest.update({
                where: { id: transportRequestId },
                data: { status: client_1.TripStatus.QUOTING },
            });
        }
        return quote;
    });
    await (0, emailService_1.sendNewQuoteEmail)(transportRequest.customer.email, transportRequest.id);
    return quote;
}
async function listQuotesForTransportRequest(transportRequestId, currentUser) {
    const transportRequest = await db_1.prisma.transportRequest.findUnique({
        where: { id: transportRequestId },
    });
    if (!transportRequest) {
        throw new AppError_1.AppError("Transport request not found", 404);
    }
    const withQuoteFinancials = (quote) => {
        const financials = calculateTripFinancials(quote.amount, quote.fuelBudget ?? 0);
        return {
            ...quote,
            carGoFee: financials.carGoFee,
            bookingAmount: financials.bookingAmount,
        };
    };
    if (currentUser.role === client_1.UserRole.DRIVER) {
        const driver = await getDriverForCurrentUser(currentUser);
        const quotes = await db_1.prisma.driverQuote.findMany({
            where: {
                transportRequestId,
                driverId: driver.id,
            },
            include: {
                driver: { select: QUOTE_DRIVER_SELECT },
            },
        });
        return quotes.map(withQuoteFinancials);
    }
    await verifyRequestOwnershipForCustomerOrRepresentative(transportRequestId, currentUser);
    const quotes = await db_1.prisma.driverQuote.findMany({
        where: { transportRequestId },
        include: {
            driver: { select: QUOTE_DRIVER_SELECT },
        },
    });
    return quotes.map(withQuoteFinancials);
}
async function getQuoteById(quoteId, currentUser) {
    const quote = await db_1.prisma.driverQuote.findUnique({
        where: { id: quoteId },
        include: {
            transportRequest: true,
            driver: { select: QUOTE_DRIVER_SELECT },
        },
    });
    if (!quote) {
        throw new AppError_1.AppError("Quote not found", 404);
    }
    if (currentUser.role === client_1.UserRole.DRIVER) {
        const driver = await getDriverForCurrentUser(currentUser);
        if (quote.driverId !== driver.id) {
            throw new AppError_1.AppError("Forbidden", 403);
        }
        return quote;
    }
    await verifyRequestOwnershipForCustomerOrRepresentative(quote.transportRequestId, currentUser);
    return quote;
}
async function selectQuote(quoteId, currentUser) {
    if (currentUser.role !== client_1.UserRole.CUSTOMER &&
        currentUser.role !== client_1.UserRole.AUTHORIZED_REPRESENTATIVE &&
        currentUser.role !== client_1.UserRole.ADMIN) {
        throw new AppError_1.AppError("Only customers or authorized representatives may select a quote", 403);
    }
    const quote = await db_1.prisma.driverQuote.findUnique({
        where: { id: quoteId },
        include: {
            transportRequest: true,
        },
    });
    if (!quote) {
        throw new AppError_1.AppError("Quote not found", 404);
    }
    const transportRequest = quote.transportRequest;
    if (transportRequest.status === client_1.TripStatus.CANCELLED) {
        throw new AppError_1.AppError("Cannot select a quote for a cancelled transport request", 400);
    }
    if (transportRequest.status === client_1.TripStatus.DRIVER_SELECTED) {
        throw new AppError_1.AppError("A driver has already been selected for this transport request", 400);
    }
    await verifyRequestOwnershipForCustomerOrRepresentative(transportRequest.id, currentUser);
    const selectedQuote = await db_1.prisma.$transaction(async (tx) => {
        await tx.transportRequest.update({
            where: { id: transportRequest.id },
            data: { status: client_1.TripStatus.DRIVER_SELECTED },
        });
        await tx.driverQuote.update({
            where: { id: quoteId },
            data: { status: QUOTE_STATUS_SELECTED },
        });
        await tx.driverQuote.updateMany({
            where: {
                transportRequestId: transportRequest.id,
                id: { not: quoteId },
            },
            data: { status: QUOTE_STATUS_REJECTED },
        });
        const normalizedDriverFee = Number.isFinite(Number(quote.amount)) ? Number(quote.amount) : 0;
        const normalizedFuelBudget = Number.isFinite(Number(quote.fuelBudget ?? 0)) ? Number(quote.fuelBudget ?? 0) : 0;
        const tripFinancials = calculateTripFinancials(normalizedDriverFee, normalizedFuelBudget);
        await tx.trip.create({
            data: {
                transportRequestId: transportRequest.id,
                customerId: transportRequest.customerId,
                authorizedRepresentativeId: transportRequest.authorizedRepresentativeId,
                driverId: quote.driverId,
                vehicleDetailId: transportRequest.vehicleDetailId,
                status: client_1.TripStatus.PAYMENT_PENDING,
                bookingAmount: tripFinancials.bookingAmount,
                driverFee: tripFinancials.driverFee,
                fuelBudget: tripFinancials.fuelBudget,
                carGoFee: tripFinancials.carGoFee,
                driverAmountReleased: 0,
                driverAmountRemaining: tripFinancials.totalDriverEntitlement,
                refundAmount: 0,
            },
        });
        return tx.driverQuote.findUnique({
            where: { id: quoteId },
            include: {
                driver: { select: QUOTE_DRIVER_SELECT },
            },
        });
    });
    if (!selectedQuote) {
        throw new AppError_1.AppError("Unable to select quote", 500);
    }
    return selectedQuote;
}
async function listMyQuotes(currentUser) {
    if (currentUser.role !== client_1.UserRole.DRIVER) {
        throw new AppError_1.AppError("Only drivers may view their own quotations", 403);
    }
    const driver = await getDriverForCurrentUser(currentUser);
    return db_1.prisma.driverQuote.findMany({
        where: { driverId: driver.id },
        include: {
            transportRequest: true,
        },
    });
}
