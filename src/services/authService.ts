import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "../db";
import { AccountStatus, DriverVerificationStatus, UserRole } from "@prisma/client";
import { config } from "../config";
import { AppError } from "../errors/AppError";
import {
  validateEmailInput,
  validateNewPasswordInput,
  normalizeKenyanPhoneNumber,
  validateRegistrationInput,
} from "../authValidation";
import {
  AuthAuditRequestContext,
  createAuthAuditEvent,
  logAuthAuditEventBestEffort,
} from "./authAuditService";
import { sendWelcomeEmail } from "./emailService";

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
  phoneNumber?: string,
) {
  if (acceptedTerms !== true) {
    throw new AppError("You must accept the Privacy Policy to register", 400);
  }

  if (!isPublicRegistrationRole(role)) {
    throw new AppError("Invalid role for public registration", 400);
  }

  const validatedInput = validateRegistrationInput(email, password, fullName);
  const validatedPhoneNumber = role === UserRole.DRIVER
    ? normalizeKenyanPhoneNumber(phoneNumber)
    : undefined;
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

  const createdUser = await prisma.$transaction(async (tx) => {
    const createdUser = await tx.user.create({
      data: {
        email: validatedInput.email,
        passwordHash,
        fullName: validatedInput.fullName,
        phoneNumber: validatedPhoneNumber,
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

  await sendWelcomeEmail(createdUser.email, createdUser.fullName ?? "there");
  return createdUser;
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

export async function requestPasswordReset(email: unknown) {
  const normalizedEmail = validateEmailInput(email);
  const user = await prisma.user.findFirst({
    where: {
      email: normalizedEmail,
      accountStatus: AccountStatus.ACTIVE,
      deletedAt: null,
    },
    select: { id: true },
  });

  if (!user) return;

  const rawToken = randomBytes(32).toString("hex");
  const resetToken = createHash("sha256").update(rawToken).digest("hex");
  const resetTokenExpiry = new Date(Date.now() + 60 * 60 * 1000);

  await prisma.user.update({
    where: { id: user.id },
    data: { resetToken, resetTokenExpiry },
  });

  if (process.env.NODE_ENV === "development") {
    console.info("[Password reset] Development reset token:", rawToken);
  }
}

export async function resetUserPassword(token: unknown, newPassword: unknown) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/i.test(token)) {
    throw new AppError("Invalid or expired reset token", 400);
  }
  const password = validateNewPasswordInput(newPassword);
  const resetToken = createHash("sha256").update(token).digest("hex");
  const now = new Date();
  const user = await prisma.user.findFirst({
    where: {
      resetToken,
      resetTokenExpiry: { gt: now },
      accountStatus: AccountStatus.ACTIVE,
      deletedAt: null,
    },
    select: { id: true },
  });

  if (!user) {
    throw new AppError("Invalid or expired reset token", 400);
  }

  const passwordHash = await hashPassword(password);
  const consumed = await prisma.user.updateMany({
    where: {
      id: user.id,
      resetToken,
      resetTokenExpiry: { gt: now },
      accountStatus: AccountStatus.ACTIVE,
      deletedAt: null,
    },
    data: {
      passwordHash,
      resetToken: null,
      resetTokenExpiry: null,
    },
  });

  if (consumed.count !== 1) {
    throw new AppError("Invalid or expired reset token", 400);
  }
}

export function createJwtToken(payload: AuthPayload) {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: "8h" });
}

export function verifyJwtToken(token: string) {
  return jwt.verify(token, config.jwtSecret) as AuthPayload;
}
