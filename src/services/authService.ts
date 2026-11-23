import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { randomBytes } from "node:crypto";
import { prisma } from "../db";
import { AccountStatus, DriverVerificationStatus, UserRole } from "@prisma/client";
import { config } from "../config";
import { AppError } from "../errors/AppError";
import { validateRegistrationInput } from "../authValidation";
import {
  AuthAuditRequestContext,
  createAuthAuditEvent,
  logAuthAuditEventBestEffort,
} from "./authAuditService";

const SALT_ROUNDS = 12;

const PUBLIC_REGISTRATION_ROLES = new Set<string>(["CUSTOMER", "DRIVER"]);

export type PublicRegistrationRole = Extract<UserRole, "CUSTOMER" | "DRIVER">;

export function isPublicRegistrationRole(role: unknown): role is PublicRegistrationRole {
  return typeof role === "string" && PUBLIC_REGISTRATION_ROLES.has(role);
}

export interface AuthPayload {
  userId: string;
  role: UserRole;
}

export async function hashPassword(password: string) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

export async function comparePassword(password: string, hash: string) {
  return bcrypt.compare(password, hash);
}

export async function registerUser(
  email: string,
  password: string,
  fullName: string | undefined,
  role: PublicRegistrationRole,
  acceptedTerms: boolean,
  requestContext?: AuthAuditRequestContext,
) {
  if (acceptedTerms !== true) {
    throw new AppError("You must accept the Privacy Policy to register", 400);
  }

  if (!isPublicRegistrationRole(role)) {
    throw new AppError("Invalid role for public registration", 400);
  }

  const validatedInput = validateRegistrationInput(email, password, fullName);
  const existing = await prisma.user.findUnique({ where: { email: validatedInput.email } });
  if (existing) {
    logAuthAuditEventBestEffort({
      action: "REGISTRATION_FAILED",
      actorId: null,
      emailAttempted: validatedInput.email,
      reason: "EMAIL_ALREADY_IN_USE",
      requestContext,
    });
    throw new Error("Email already in use");
  }

  const passwordHash = await hashPassword(validatedInput.password);
  const consentGivenAt = new Date();

  return prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        email: validatedInput.email,
        passwordHash,
        fullName: validatedInput.fullName,
        role,
        consentGivenAt,
        consentVersion: "v1.0",
      },
    });

    if (role === UserRole.DRIVER) {
      await tx.driver.create({
        data: {
          userId: createdUser.id,
          verified: false,
          verificationStatus: DriverVerificationStatus.PENDING,
        },
      });
    }

    await createAuthAuditEvent({
      action: "REGISTRATION_SUCCESS",
      actorId: createdUser.id,
      emailAttempted: validatedInput.email,
      requestContext,
      tx,
    });

    return createdUser;
  });
}

export async function deleteUserAccount(userId: string) {
  const passwordHash = await hashPassword(randomBytes(32).toString("hex"));
  const result = await prisma.user.updateMany({
    where: { id: userId, deletedAt: null },
    data: {
      deletedAt: new Date(),
      email: `deleted_${userId}@cargoke.com`,
      fullName: "Deleted User",
      passwordHash,
      accountStatus: AccountStatus.DEACTIVATED,
    },
  });

  if (result.count !== 1) {
    throw new AppError("User not found or already deleted", 404);
  }
}

export function createJwtToken(payload: AuthPayload) {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: "8h" });
}

export function verifyJwtToken(token: string) {
  return jwt.verify(token, config.jwtSecret) as AuthPayload;
}
