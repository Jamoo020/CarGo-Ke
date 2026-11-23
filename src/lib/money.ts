import { AppError } from "../errors/AppError";
import { Prisma } from "@prisma/client";

export type MoneyValue = number | Prisma.Decimal;

export function toMoneyNumber(value: MoneyValue): number {
  return typeof value === "number" ? value : value.toNumber();
}

/**
 * Converts a currency value to integer cents so calculations avoid floating-point currency arithmetic.
 */
export function toCents(value: MoneyValue): number {
  const amount = toMoneyNumber(value);
  if (!Number.isFinite(amount)) {
    throw new AppError("Invalid money value", 400);
  }

  return Math.round((amount + Number.EPSILON) * 100);
}

/**
 * Converts integer cents to a currency value after calculations have been performed in cents.
 */
export function fromCents(cents: number): number {
  return cents / 100;
}

/**
 * Calculates the subtotal, 7% CarGo fee, and booking amount in cents to avoid floating-point drift.
 */
export function calculateCarGoFee(
  driverFee: MoneyValue,
  fuelBudget: MoneyValue,
): { subtotalCents: number; carGoFeeCents: number; bookingAmountCents: number } {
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
export function calculateDriverRelease(
  driverFee: MoneyValue,
): { firstReleaseCents: number; finalReleaseCents: number } {
  const totalCents = toCents(driverFee);
  const firstReleaseCents = Math.round(totalCents * 0.3);

  return {
    firstReleaseCents,
    finalReleaseCents: totalCents - firstReleaseCents,
  };
}
