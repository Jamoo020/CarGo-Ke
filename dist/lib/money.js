"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.toMoneyNumber = toMoneyNumber;
exports.toCents = toCents;
exports.fromCents = fromCents;
exports.calculateCarGoFee = calculateCarGoFee;
exports.calculateDriverRelease = calculateDriverRelease;
const AppError_1 = require("../errors/AppError");
function toMoneyNumber(value) {
    return typeof value === "number" ? value : value.toNumber();
}
/**
 * Converts a currency value to integer cents so calculations avoid floating-point currency arithmetic.
 */
function toCents(value) {
    const amount = toMoneyNumber(value);
    if (!Number.isFinite(amount)) {
        throw new AppError_1.AppError("Invalid money value", 400);
    }
    return Math.round((amount + Number.EPSILON) * 100);
}
/**
 * Converts integer cents to a currency value after calculations have been performed in cents.
 */
function fromCents(cents) {
    return cents / 100;
}
/**
 * Calculates the subtotal, 7% CarGo fee, and booking amount in cents to avoid floating-point drift.
 */
function calculateCarGoFee(driverFee, fuelBudget) {
    const subtotalCents = toCents(driverFee) + toCents(fuelBudget);
    const carGoFeeCents = Math.round(subtotalCents * 0.07);
    return {
        subtotalCents,
        carGoFeeCents,
        bookingAmountCents: subtotalCents + carGoFeeCents,
    };
}
/**
 * Splits a driver fee into a rounded 30% first release and an exact remainder in cents.
 */
function calculateDriverRelease(driverFee) {
    const totalCents = toCents(driverFee);
    const firstReleaseCents = Math.round(totalCents * 0.3);
    return {
        firstReleaseCents,
        finalReleaseCents: totalCents - firstReleaseCents,
    };
}
