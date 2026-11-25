import { Request, Response, NextFunction } from "express";
import {
  registerUser,
  createJwtToken,
  comparePassword,
  deleteUserAccount,
  isPublicRegistrationRole,
  requestPasswordReset,
  resetUserPassword,
} from "../services/authService";
import { findUserByEmail, findUserById, sanitizeUser } from "../services/userService";
import { AppError } from "../errors/AppError";
import { AuthRequest } from "../middleware/authMiddleware";
import { validateLoginInput } from "../authValidation";
import {
  AuthAuditRequestContext,
  logAuthAuditEventBestEffort,
} from "../services/authAuditService";

function getAuthAuditContext(req: Request): AuthAuditRequestContext {
  return {
    ipAddress: req.ip ?? null,
    userAgent: req.get("user-agent")?.slice(0, 512) ?? null,
  };
}

export async function register(req: Request, res: Response, next: NextFunction) {
  try {
    const { email, password, fullName, phoneNumber, role, acceptedTerms } = req.body;

    if (!email || !password || !role) {
      throw new AppError("Missing required registration fields", 400);
    }

    if (!isPublicRegistrationRole(role)) {
      throw new AppError("Invalid role for public registration", 400);
    }

    const user = await registerUser(
      email,
      password,
      fullName,
      role,
      acceptedTerms,
      getAuthAuditContext(req),
      phoneNumber,
    );
    res.status(201).json({ data: sanitizeUser(user) });
  } catch (error) {
    if (error instanceof Error && error.message === "Email already in use") {
      return next(new AppError(error.message, 409));
    }
    next(error);
  }
}

export async function login(req: Request, res: Response, next: NextFunction) {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      throw new AppError("Email and password are required", 400);
    }

    const validatedInput = validateLoginInput(email, password);
    const requestContext = getAuthAuditContext(req);
    const user = await findUserByEmail(validatedInput.email);
    if (!user) {
      logAuthAuditEventBestEffort({
        action: "LOGIN_FAILED",
        actorId: null,
        emailAttempted: validatedInput.email,
        reason: "INVALID_CREDENTIALS",
        requestContext,
      });
      throw new AppError("Invalid credentials", 401);
    }

    const valid = await comparePassword(validatedInput.password, user.passwordHash);
    if (!valid) {
      logAuthAuditEventBestEffort({
        action: "LOGIN_FAILED",
        actorId: null,
        emailAttempted: validatedInput.email,
        reason: "INVALID_CREDENTIALS",
        requestContext,
      });
      throw new AppError("Invalid credentials", 401);
    }

    const token = createJwtToken({ userId: user.id, role: user.role });
    logAuthAuditEventBestEffort({
      action: "LOGIN_SUCCESS",
      actorId: user.id,
      emailAttempted: validatedInput.email,
      requestContext,
    });
    res.status(200).json({ data: { token, user: sanitizeUser(user) } });
  } catch (error) {
    next(error);
  }
}

export async function forgotPassword(req: Request, res: Response, next: NextFunction) {
  try {
    await requestPasswordReset(req.body?.email);
    res.status(200).json({
      data: {
        message: "If an account exists for this email, password reset instructions will be sent.",
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function resetPassword(req: Request, res: Response, next: NextFunction) {
  try {
    await resetUserPassword(req.body?.token, req.body?.newPassword);
    res.status(200).json({ data: { message: "Password reset successfully." } });
  } catch (error) {
    next(error);
  }
}

export async function me(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const user = await findUserById(req.user.userId);
    if (!user) {
      throw new AppError("User not found", 404);
    }

    res.status(200).json({ data: sanitizeUser(user) });
  } catch (error) {
    next(error);
  }
}

export async function deleteMe(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    await deleteUserAccount(req.user.userId);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

export async function adminCheck(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    res.status(200).json({ data: { message: "admin access granted" } });
  } catch (error) {
    next(error);
  }
}
