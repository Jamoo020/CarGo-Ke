import express from "express";
import request from "supertest";
import bcrypt from "bcrypt";
import { createHash } from "node:crypto";
import { AccountStatus, DriverVerificationStatus, UserRole } from "@prisma/client";
import { prisma } from "../db";
import authRoutes from "../routes/authRoutes";
import usersRoutes from "../routes/usersRoutes";
import { errorHandler } from "../middleware/errorHandler";
import { validateRegistration } from "../middleware/validateRequest";
import { createJwtToken, deleteUserAccount, registerUser } from "./authService";
import { register } from "../controllers/authController";
import { sendWelcomeEmail } from "./emailService";

jest.mock("../db", () => ({
  prisma: {
    user: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    driver: {
      create: jest.fn(),
    },
    auditLog: {
      create: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

jest.mock("./emailService", () => ({
  sendWelcomeEmail: jest.fn().mockResolvedValue(undefined),
}));

jest.mock("bcrypt", () => ({
  hash: jest.fn().mockResolvedValue("hashed-password"),
  compare: jest.fn(),
}));

const mockedPrisma = prisma as jest.Mocked<typeof prisma>;
const mockedBcryptCompare = bcrypt.compare as jest.Mock;
const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);
app.use("/api/users", usersRoutes);
app.use(errorHandler);

describe("public registration roles", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    (mockedPrisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (mockedPrisma.user.update as jest.Mock).mockResolvedValue({});
    (mockedPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    (mockedPrisma.user.create as jest.Mock).mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
      id: "user-1",
      email: data.email,
      passwordHash: data.passwordHash,
      fullName: data.fullName,
      phoneNumber: data.phoneNumber,
      role: data.role,
      accountStatus: "ACTIVE",
      consentGivenAt: data.consentGivenAt,
      consentVersion: data.consentVersion,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    }));
    (mockedPrisma.driver.create as jest.Mock).mockResolvedValue({});
    (mockedPrisma.auditLog.create as jest.Mock).mockResolvedValue({});
    mockedBcryptCompare.mockReset();
    mockedBcryptCompare.mockResolvedValue(false);
    (mockedPrisma.$transaction as jest.Mock).mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) => callback(mockedPrisma),
    );
  });

  it("registers a customer with the customer role persisted by the service", async () => {
    const response = await request(app).post("/api/auth/register").send({
      email: "customer@example.test",
      password: "Password123!",
      role: "CUSTOMER",
      acceptedTerms: true,
    });

    expect(response.status).toBe(201);
    expect(response.body.data.role).toBe(UserRole.CUSTOMER);
    expect(mockedPrisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: UserRole.CUSTOMER }) }),
    );
    expect(mockedPrisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          consentGivenAt: expect.any(Date),
          consentVersion: "v1.0",
        }),
      }),
    );
    expect(mockedPrisma.driver.create).not.toHaveBeenCalled();
    expect(sendWelcomeEmail).toHaveBeenCalledWith("customer@example.test", "there");
    expect(mockedPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "REGISTRATION_SUCCESS",
          actorId: "user-1",
          entityId: "user-1",
          result: "SUCCESS",
          metadata: expect.objectContaining({
            emailAttempted: "customer@example.test",
            ipAddress: expect.any(String),
          }),
        }),
      }),
    );
  });

  it("registers a driver with pending verification and persists the driver role", async () => {
    const response = await request(app).post("/api/auth/register").send({
      email: "driver@example.test",
      password: "Password123!",
      phoneNumber: "0712345678",
      role: "DRIVER",
      acceptedTerms: true,
    });

    expect(response.status).toBe(201);
    expect(response.body.data.role).toBe(UserRole.DRIVER);
    expect(mockedPrisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ role: UserRole.DRIVER }) }),
    );
    expect(mockedPrisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ phoneNumber: "254712345678" }),
      }),
    );
    expect(mockedPrisma.driver.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        verified: false,
        verificationStatus: DriverVerificationStatus.PENDING,
      },
    });
  });

  it("requires a valid Kenyan mobile number for driver registration", async () => {
    const registrationApp = express();
    registrationApp.use(express.json());
    registrationApp.post("/register", validateRegistration, register);
    registrationApp.use(errorHandler);

    const response = await request(registrationApp).post("/register").send({
      email: "driver@example.test",
      password: "Password123!",
      role: "DRIVER",
      acceptedTerms: true,
    });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Enter a valid Kenyan mobile phone number");
    expect(mockedPrisma.user.create).not.toHaveBeenCalled();
    expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["ADMIN", "AUTHORIZED_REPRESENTATIVE", "SUPERUSER"])(
    "rejects privileged or unsupported public role %s before persistence",
    async (role) => {
      const response = await request(app).post("/api/auth/register").send({
        email: "attacker@example.test",
        password: "Password123!",
        role,
        acceptedTerms: true,
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe("Invalid role for public registration");
      expect(mockedPrisma.user.create).not.toHaveBeenCalled();
      expect(mockedPrisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it("rejects privileged roles when the shared registration service is called directly", async () => {
    await expect(
      registerUser("attacker@example.test", "Password123!", undefined, UserRole.ADMIN as never, true),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "Invalid role for public registration",
    });

    expect(mockedPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockedPrisma.user.create).not.toHaveBeenCalled();
  });

  it("requires a driver phone number when the registration service is called directly", async () => {
    await expect(
      registerUser("driver@example.test", "Password123!", undefined, UserRole.DRIVER, true),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "Enter a valid Kenyan mobile phone number",
    });

    expect(mockedPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockedPrisma.user.create).not.toHaveBeenCalled();
  });

  it("returns a conflict and logs when duplicate-registration auditing fails", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({ id: "existing-user" });
    (mockedPrisma.auditLog.create as jest.Mock).mockRejectedValue(new Error("audit store unavailable"));

    const registrationApp = express();
    registrationApp.use(express.json());
    registrationApp.post("/register", (req, res, next) => {
      void register(req, res, next);
    });
    registrationApp.use(errorHandler);

    try {
      const response = await request(registrationApp).post("/register").send({
        email: "customer@example.test",
        password: "Password123!",
        role: "CUSTOMER",
        acceptedTerms: true,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(response.status).toBe(409);
      expect(response.body.error).toBe("Email already in use");
      expect(consoleError).toHaveBeenCalledWith(
        "[AuthAudit] Failed to log event",
        expect.any(Error),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it("logs failed login attempts for unknown users without revealing account existence", async () => {
    const response = await request(app).post("/api/auth/login").send({
      email: "missing@example.test",
      password: "Password123!",
    });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("Invalid credentials");
    expect(mockedPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "LOGIN_FAILED",
          actorId: null,
          reason: "INVALID_CREDENTIALS",
          result: "FAILURE",
        }),
      }),
    );
  });

  it("logs failed login attempts for incorrect passwords", async () => {
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "user-1",
      email: "customer@example.test",
      passwordHash: "hashed-password",
      role: UserRole.CUSTOMER,
    });

    const response = await request(app).post("/api/auth/login").send({
      email: "customer@example.test",
      password: "Password123!",
    });

    expect(response.status).toBe(401);
    expect(response.body.error).toBe("Invalid credentials");
    expect(mockedPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "LOGIN_FAILED",
          actorId: null,
          reason: "INVALID_CREDENTIALS",
        }),
      }),
    );
  });

  it("logs successful login before returning the token", async () => {
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "user-1",
      email: "customer@example.test",
      passwordHash: "hashed-password",
      role: UserRole.CUSTOMER,
    });
    mockedBcryptCompare.mockResolvedValue(true);

    const response = await request(app).post("/api/auth/login").send({
      email: "customer@example.test",
      password: "Password123!",
    });

    expect(response.status).toBe(200);
    expect(response.body.data.token).toEqual(expect.any(String));
    expect(mockedPrisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "LOGIN_SUCCESS",
          actorId: "user-1",
          entityId: "user-1",
          result: "SUCCESS",
        }),
      }),
    );
  });

  it("returns a login token and logs when the audit write fails", async () => {
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "user-1",
      email: "customer@example.test",
      passwordHash: "hashed-password",
      role: UserRole.CUSTOMER,
    });
    mockedBcryptCompare.mockResolvedValue(true);
    (mockedPrisma.auditLog.create as jest.Mock).mockRejectedValue(new Error("audit store unavailable"));

    try {
      const response = await request(app).post("/api/auth/login").send({
        email: "customer@example.test",
        password: "Password123!",
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(response.status).toBe(200);
      expect(response.body.data.token).toEqual(expect.any(String));
      expect(consoleError).toHaveBeenCalledWith(
        "[AuthAudit] Failed to log event",
        expect.any(Error),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it.each([
    { email: "a", password: "Password123!" },
    { email: "customer@example.test", password: "short" },
    { email: "customer@example.test", password: "x".repeat(73) },
  ])("rejects invalid registration data when the shared service is called directly", async ({ email, password }) => {
    await expect(
      registerUser(email, password, undefined, UserRole.CUSTOMER, true),
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(mockedPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockedPrisma.user.create).not.toHaveBeenCalled();
  });

  it.each([false, undefined])("rejects registration unless terms are accepted (%s)", async (acceptedTerms) => {
    await expect(
      registerUser(
        "customer@example.test",
        "Password123!",
        undefined,
        UserRole.CUSTOMER,
        acceptedTerms as boolean,
      ),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: "You must accept the Privacy Policy to register",
    });

    expect(mockedPrisma.user.findUnique).not.toHaveBeenCalled();
    expect(mockedPrisma.user.create).not.toHaveBeenCalled();
  });

  it("soft-deletes the account without deleting related records", async () => {
    (mockedPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    await deleteUserAccount("user-1");

    expect(mockedPrisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "user-1", deletedAt: null },
      data: expect.objectContaining({
        deletedAt: expect.any(Date),
        email: "deleted_user-1@cargoke.com",
        fullName: "Deleted User",
        passwordHash: "hashed-password",
        accountStatus: AccountStatus.DEACTIVATED,
      }),
    });
  });

  it("exposes account deletion at the authenticated /api/users/me endpoint", async () => {
    (mockedPrisma.user.findUnique as jest.Mock).mockResolvedValue({
      id: "user-1",
      role: UserRole.CUSTOMER,
      accountStatus: AccountStatus.ACTIVE,
    });
    (mockedPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    const token = createJwtToken({ userId: "user-1", role: UserRole.CUSTOMER });

    const response = await request(app)
      .delete("/api/users/me")
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(204);
    expect(mockedPrisma.user.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-1", deletedAt: null },
        data: expect.objectContaining({
          email: "deleted_user-1@cargoke.com",
          accountStatus: AccountStatus.DEACTIVATED,
        }),
      }),
    );
  });

  it("uses the same forgot-password response for existing and unknown emails", async () => {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    const consoleInfo = jest.spyOn(console, "info").mockImplementation(() => undefined);

    try {
      const unknownResponse = await request(app)
        .post("/api/auth/forgot-password")
        .send({ email: "unknown@example.test" });

      expect(mockedPrisma.user.update).not.toHaveBeenCalled();
      (mockedPrisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "user-1" });

      const knownResponse = await request(app)
        .post("/api/auth/forgot-password")
        .send({ email: "customer@example.test" });

      expect(knownResponse.status).toBe(200);
      expect(knownResponse.body).toEqual(unknownResponse.body);
      expect(knownResponse.body.data.message).toMatch(/if an account exists/i);

      const updateCall = (mockedPrisma.user.update as jest.Mock).mock.calls[0][0];
      const rawToken = consoleInfo.mock.calls[0][1] as string;
      const expiry = updateCall.data.resetTokenExpiry as Date;
      const expiryWindowMs = expiry.getTime() - Date.now();
      expect(rawToken).toMatch(/^[a-f0-9]{64}$/);
      expect(expiryWindowMs).toBeGreaterThan(59 * 60 * 1000);
      expect(expiryWindowMs).toBeLessThanOrEqual(60 * 60 * 1000);
      expect(updateCall).toEqual({
        where: { id: "user-1" },
        data: {
          resetToken: createHash("sha256").update(rawToken).digest("hex"),
          resetTokenExpiry: expect.any(Date),
        },
      });
      expect(mockedPrisma.user.findFirst).toHaveBeenLastCalledWith({
        where: {
          email: "customer@example.test",
          accountStatus: AccountStatus.ACTIVE,
          deletedAt: null,
        },
        select: { id: true },
      });
    } finally {
      consoleInfo.mockRestore();
      if (originalNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = originalNodeEnv;
      }
    }
  });

  it("consumes a valid reset token and updates the password", async () => {
    const rawToken = "ab".repeat(32);
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    (mockedPrisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "user-1" });
    (mockedPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    const response = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: rawToken, newPassword: "NewPassword123!" });

    expect(response.status).toBe(200);
    expect(response.body.data.message).toBe("Password reset successfully.");
    expect(mockedPrisma.user.findFirst).toHaveBeenCalledWith({
      where: {
        resetToken: tokenHash,
        resetTokenExpiry: { gt: expect.any(Date) },
        accountStatus: AccountStatus.ACTIVE,
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(mockedPrisma.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: "user-1",
        resetToken: tokenHash,
        resetTokenExpiry: { gt: expect.any(Date) },
        accountStatus: AccountStatus.ACTIVE,
        deletedAt: null,
      },
      data: {
        passwordHash: "hashed-password",
        resetToken: null,
        resetTokenExpiry: null,
      },
    });
  });

  it("rejects expired or already-consumed reset tokens", async () => {
    const response = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: "cd".repeat(32), newPassword: "NewPassword123!" });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Invalid or expired reset token");
    expect(mockedPrisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("rejects reset-token races when another request consumes the token first", async () => {
    (mockedPrisma.user.findFirst as jest.Mock).mockResolvedValue({ id: "user-1" });
    (mockedPrisma.user.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

    const response = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: "ef".repeat(32), newPassword: "NewPassword123!" });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe("Invalid or expired reset token");
  });

  it("rejects weak or oversized replacement passwords before looking up a token", async () => {
    const weakPasswordResponse = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: "01".repeat(32), newPassword: "short" });
    const oversizedPasswordResponse = await request(app)
      .post("/api/auth/reset-password")
      .send({ token: "02".repeat(32), newPassword: "x".repeat(73) });

    expect(weakPasswordResponse.status).toBe(400);
    expect(oversizedPasswordResponse.status).toBe(400);
    expect(mockedPrisma.user.findFirst).not.toHaveBeenCalled();
  });
});
