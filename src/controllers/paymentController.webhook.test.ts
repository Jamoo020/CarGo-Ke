import crypto from "crypto";
import { NextFunction, Response } from "express";
import {
  createPayment,
  mpesaB2cResultCallback,
  mpesaB2cTimeoutCallback,
  mpesaPaymentCallback,
  paymentWebhook,
  simulateMockPaymentSuccess,
} from "./paymentController";
import {
  createTripPayment,
  handleMpesaCallback,
  processProviderPaymentCallback,
  simulateMockMpesaSuccess,
} from "../services/paymentService";
import { handleB2cResult, handleB2cTimeout } from "../services/mpesaRefundService";
import { AuthRequest } from "../middleware/authMiddleware";
import { PAYMENT_WEBHOOK_SIGNATURE_HEADER } from "../services/paymentProvider";

jest.mock("../config", () => ({
  config: { environment: "production" },
  getPaymentWebhookSecret: () => "test-webhook-secret-with-at-least-32-chars",
}));

jest.mock("../db", () => ({ prisma: {} }));
jest.mock("../services/paymentService", () => ({
  createTripPayment: jest.fn(),
  handleB2cResult: jest.fn(),
  handleB2cTimeout: jest.fn(),
  confirmTripPayment: jest.fn(),
  getPayment: jest.fn(),
  getTripPayment: jest.fn(),
  processProviderPaymentCallback: jest.fn(),
  handleMpesaCallback: jest.fn(),
  simulateMockMpesaSuccess: jest.fn(),
}));
jest.mock("../services/mpesaRefundService", () => ({
  handleB2cResult: jest.fn(),
  handleB2cTimeout: jest.fn(),
}));

const secret = "test-webhook-secret-with-at-least-32-chars";
const rawBody = '{"providerReference":"provider-1","amount":100}';

function request(signature?: string) {
  return {
    header: jest.fn().mockReturnValue(signature),
    rawBody,
    body: JSON.parse(rawBody),
  };
}

function response() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe("payment webhook controller verification", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns both canonical payment and attempt from payment creation", async () => {
    const result = {
      payment: { id: "payment-1", status: "PENDING" },
      attempt: { id: "attempt-1", providerReference: "attempt-ref-1" },
    };
    (createTripPayment as jest.Mock).mockResolvedValue(result);
    const req = {
      body: { payerPhone: "254712345678" },
      params: { tripId: "trip-1" },
      user: { userId: "customer-1", role: "CUSTOMER" },
    } as unknown as AuthRequest;
    const res = response();

    await createPayment(req, res as unknown as Response, jest.fn() as NextFunction);

    expect(createTripPayment).toHaveBeenCalledWith("trip-1", req.user, {
      payerPhone: "254712345678",
    });
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith({ data: result });
  });

  it("passes the Safaricom STK callback to the M-Pesa handler without HMAC verification", async () => {
    const callback = { CheckoutRequestID: "checkout-1", ResultCode: 0 };
    const req = { body: { Body: { stkCallback: callback } } };
    const res = response();
    const next = jest.fn();

    await mpesaPaymentCallback(
      req as unknown as Parameters<typeof mpesaPaymentCallback>[0],
      res as unknown as Response,
      next as NextFunction,
    );

    expect(handleMpesaCallback).toHaveBeenCalledWith(callback);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(next).not.toHaveBeenCalled();
  });

  it.each([
    ["result", mpesaB2cResultCallback, handleB2cResult],
    ["timeout", mpesaB2cTimeoutCallback, handleB2cTimeout],
  ] as const)("acknowledges M-Pesa B2C %s callbacks without HMAC verification", async (_kind, controller, service) => {
    const body = { Result: { ConversationID: "conversation-1" } };
    const req = { body };
    const res = response();
    const next = jest.fn();

    await controller(
      req as unknown as Parameters<typeof controller>[0],
      res as unknown as Response,
      next as NextFunction,
    );

    expect(service).toHaveBeenCalledWith(body);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ ResultCode: 0, ResultDesc: "Callback accepted" });
    expect(next).not.toHaveBeenCalled();
  });

  it("passes authenticated mock-success requests through the simulation service", async () => {
    const payment = { id: "payment-1", status: "CONFIRMED" };
    (simulateMockMpesaSuccess as jest.Mock).mockResolvedValue(payment);
    const req = {
      params: { paymentId: "payment-1" },
      user: { userId: "customer-1", role: "CUSTOMER" },
    } as unknown as Parameters<typeof simulateMockPaymentSuccess>[0];
    const res = response();

    await simulateMockPaymentSuccess(req, res as unknown as Response, jest.fn() as NextFunction);

    expect(simulateMockMpesaSuccess).toHaveBeenCalledWith("payment-1", req.user);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith({ data: payment });
  });

  it.each(["missing", "invalid"])("does not process a payment when the signature is %s", async (kind) => {
    const signature = kind === "missing"
      ? undefined
      : "invalid-signature";
    const req = request(signature);
    const res = response();
    const next = jest.fn();

    await paymentWebhook(
      req as unknown as Parameters<typeof paymentWebhook>[0],
      res as unknown as Response,
      next as NextFunction,
    );

    expect(processProviderPaymentCallback).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });

  it("processes a payment only after verifying the signature over the raw body", async () => {
    const signature = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    const req = request(signature);
    const res = response();

    await paymentWebhook(
      req as unknown as Parameters<typeof paymentWebhook>[0],
      res as unknown as Response,
      jest.fn() as NextFunction,
    );

    expect(req.header).toHaveBeenCalledWith(PAYMENT_WEBHOOK_SIGNATURE_HEADER);
    expect(processProviderPaymentCallback).toHaveBeenCalledWith(JSON.parse(rawBody));
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
