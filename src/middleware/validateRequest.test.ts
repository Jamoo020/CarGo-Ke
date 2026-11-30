import { NextFunction, Request, Response } from "express";
import { AppError } from "../errors/AppError";
import {
  validateLogin,
  validateRegistration,
  validateInspection,
  validateTransportRequestCreation,
} from "./validateRequest";

describe("validateTransportRequestCreation location requirements", () => {
  const validBody = {
    origin: "Kisumu, Kenya",
    destination: "Nakuru, Kenya",
    pickupAddress: "Kisumu, Kenya",
    pickupLatitude: -0.0917,
    pickupLongitude: 34.768,
    destinationAddress: "Nakuru, Kenya",
    destinationLatitude: -0.3031,
    destinationLongitude: 36.08,
    make: "Toyota",
    model: "Hilux",
    year: 2022,
    registrationNumber: "KAB 123A",
  };

  function validate(body: Record<string, unknown>) {
    const next = jest.fn();
    validateTransportRequestCreation(
      { body } as Request,
      {} as Response,
      next as NextFunction,
    );
    return next;
  }

  it("accepts distinct Kenyan locations with complete vehicle data", () => {
    const next = validate(validBody);
    expect(next).toHaveBeenCalledWith();
  });

  it("rejects approximate development city-centre locations", () => {
    const next = validate({
      ...validBody,
      pickupAddress: "Nairobi (approximate city centre)",
    });
    expect(next.mock.calls[0]?.[0]).toMatchObject({
      message: "Approximate development locations cannot be used for transport requests",
    } satisfies Partial<AppError>);
  });

  it.each(["pickupAddress", "destinationAddress"] as const)(
    "rejects a generic pinned placeholder in %s",
    (field) => {
      const next = validate({ ...validBody, [field]: " Pinned location " });
      expect(next.mock.calls[0]?.[0]).toMatchObject({
        message: "Enter or resolve an address for both locations",
      } satisfies Partial<AppError>);
    },
  );

  it("normalizes selected addresses across the legacy and address fields", () => {
    const req = {
      body: {
        ...validBody,
        origin: "Pinned location",
        destination: "Pinned location",
        pickupAddress: "  Mombasa, Kenya  ",
        destinationAddress: "  Nairobi, Kenya  ",
      },
    } as Request;
    const next = jest.fn();

    validateTransportRequestCreation(req, {} as Response, next as NextFunction);

    expect(next).toHaveBeenCalledWith();
    expect(req.body).toMatchObject({
      origin: "Mombasa, Kenya",
      pickupAddress: "Mombasa, Kenya",
      destination: "Nairobi, Kenya",
      destinationAddress: "Nairobi, Kenya",
    });
  });

  it("requires driving route fields to be supplied together", () => {
    const next = validate({ ...validBody, distanceMeters: 1000 });
    expect(next.mock.calls[0]?.[0]).toMatchObject({
      message: "Driving route distance, duration, and polyline must be provided together",
    } satisfies Partial<AppError>);
  });
});

describe("registration and login validation", () => {
  function runAuthValidation(
    validator: typeof validateLogin | typeof validateRegistration,
    body: Record<string, unknown>,
  ) {
    const req = { body } as Request;
    const next = jest.fn();
    validator(req, {} as Response, next as NextFunction);
    return { req, next };
  }

  it("trims registration email and an optional full name", () => {
    const { req, next } = runAuthValidation(validateRegistration, {
      email: " person@example.com ",
      password: "passphrase",
      fullName: "  Jane Doe  ",
      role: "CUSTOMER",
      acceptedTerms: true,
    });

    expect(next).toHaveBeenCalledWith();
    expect(req.body.email).toBe("person@example.com");
    expect(req.body.fullName).toBe("Jane Doe");
  });

  it.each([
    {
      scenario: "invalid email",
      body: { email: "a", password: "passphrase", role: "CUSTOMER", acceptedTerms: true },
    },
    {
      scenario: "email over 254 characters",
      body: { email: `${"a".repeat(243)}@example.com`, password: "passphrase", role: "CUSTOMER", acceptedTerms: true },
    },
    {
      scenario: "short password",
      body: { email: "person@example.com", password: "short", role: "CUSTOMER", acceptedTerms: true },
    },
    {
      scenario: "password over 72 UTF-8 bytes",
      body: { email: "person@example.com", password: "x".repeat(73), role: "CUSTOMER", acceptedTerms: true },
    },
    {
      scenario: "blank full name",
      body: { email: "person@example.com", password: "passphrase", fullName: "   ", role: "CUSTOMER", acceptedTerms: true },
    },
  ])("rejects registration with $scenario", ({ body }) => {
    const { next } = runAuthValidation(validateRegistration, body);
    expect(next.mock.calls[0]?.[0]).toMatchObject({ statusCode: 400 });
  });

  it.each([undefined, false, "true"])("requires explicit acceptance of the Privacy Policy (%s)", (acceptedTerms) => {
    const { next } = runAuthValidation(validateRegistration, {
      email: "person@example.com",
      password: "passphrase",
      role: "CUSTOMER",
      acceptedTerms,
    });

    expect(next.mock.calls[0]?.[0]).toMatchObject({
      statusCode: 400,
      message: "You must accept the Privacy Policy to register",
    });
  });

  it("allows a shorter legacy password on login and trims the email", () => {
    const { req, next } = runAuthValidation(validateLogin, {
      email: " person@example.com ",
      password: "x",
    });

    expect(next).toHaveBeenCalledWith();
    expect(req.body.email).toBe("person@example.com");
  });
});

describe("validateInspection", () => {
  function validate(body: Record<string, unknown>) {
    const next = jest.fn();
    validateInspection({ body } as Request, {} as Response, next as NextFunction);
    return next;
  }

  const validInspection = {
    type: "PICKUP",
    photoUrls: ["/api/trips/trip-1/inspections/photos/photo.jpg"],
    odometerPhotoUrl: "/api/trips/trip-1/inspections/photos/dashboard.jpg",
    vehicleCondition: "Good",
    handoverConfirmed: true,
  };

  it("accepts a dashboard photo without a numeric odometer reading", () => {
    expect(validate(validInspection)).toHaveBeenCalledWith();
  });

  it("requires a dashboard photo URL", () => {
    const { odometerPhotoUrl: _omitted, ...body } = validInspection;
    const next = validate(body);
    expect(next.mock.calls[0]?.[0]).toMatchObject({
      statusCode: 400,
      message: "odometerPhotoUrl is required",
    } satisfies Partial<AppError>);
  });

  it("still rejects a negative legacy odometer value when provided", () => {
    const next = validate({ ...validInspection, odometer: -1 });
    expect(next.mock.calls[0]?.[0]).toMatchObject({
      statusCode: 400,
      message: "odometer must be a non-negative number when provided",
    } satisfies Partial<AppError>);
  });
});
