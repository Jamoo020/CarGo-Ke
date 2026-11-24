import { NextFunction, Response } from "express";
import { AuthRequest } from "../middleware/authMiddleware";
import {
  createTripPayment,
  confirmTripPayment,
  getPayment,
  getTripPayment,
  handleMpesaCallback,
  processProviderPaymentCallback,
  simulateMockMpesaSuccess,
} from "../services/paymentService";
import { handleB2cResult, handleB2cTimeout } from "../services/mpesaRefundService";
import { AppError } from "../errors/AppError";
import { verifyPaymentWebhookSignature, getPaymentWebhookPayloadRaw, PAYMENT_WEBHOOK_SIGNATURE_HEADER } from "../services/paymentProvider";

interface RawBodyAuthRequest extends AuthRequest {
  rawBody?: string;
}

export async function createPayment(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const { tripId } = req.params;

    const payerPhone = req.body?.payerPhone;
    if (typeof payerPhone !== "string" || !payerPhone.trim()) {
      throw new AppError("payerPhone is required", 400);
    }

    const result = await createTripPayment(tripId, req.user, { payerPhone });
    res.status(201).json({ data: result });
  } catch (error) {
    next(error);
  }
}

export async function confirmPayment(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const { providerReference, providerCallbackReference } = req.body;
    const { paymentId } = req.params;

    const payment = await confirmTripPayment(paymentId, { providerReference, providerCallbackReference }, req.user);
    res.status(200).json({ data: payment });
  } catch (error) {
    next(error);
  }
}

export async function simulateMockPaymentSuccess(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const payment = await simulateMockMpesaSuccess(req.params.paymentId, req.user);
    res.status(200).json({ data: payment });
  } catch (error) {
    next(error);
  }
}

export async function mpesaPaymentCallback(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const stkCallback = req.body?.Body?.stkCallback;
    if (!stkCallback || typeof stkCallback !== "object" || Array.isArray(stkCallback)) {
      throw new AppError("Invalid M-Pesa callback payload", 400);
    }

    await handleMpesaCallback(stkCallback);
    res.status(200).json({ ResultCode: 0, ResultDesc: "Callback accepted" });
  } catch (error) {
    next(error);
  }
}

export async function mpesaB2cResultCallback(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    await handleB2cResult(req.body);
    res.status(200).json({ ResultCode: 0, ResultDesc: "Callback accepted" });
  } catch (error) {
    next(error);
  }
}

export async function mpesaB2cTimeoutCallback(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    await handleB2cTimeout(req.body);
    res.status(200).json({ ResultCode: 0, ResultDesc: "Callback accepted" });
  } catch (error) {
    next(error);
  }
}

export async function paymentWebhook(req: RawBodyAuthRequest, res: Response, next: NextFunction) {
  try {
    const signature = req.header(PAYMENT_WEBHOOK_SIGNATURE_HEADER) ?? undefined;
    if (typeof req.rawBody !== "string" || !req.rawBody) {
      throw new AppError("Missing webhook payload", 400);
    }
    const rawBody = getPaymentWebhookPayloadRaw(req.rawBody);

    verifyPaymentWebhookSignature(signature, rawBody);

    const payment = await processProviderPaymentCallback(req.body);
    res.status(200).json({ data: payment });
  } catch (error) {
    next(error);
  }
}

export async function getPaymentById(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const { paymentId } = req.params;
    const payment = await getPayment(paymentId, req.user);
    res.status(200).json({ data: payment });
  } catch (error) {
    next(error);
  }
}

export async function getPaymentForTrip(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const { tripId } = req.params;
    const payment = await getTripPayment(tripId, req.user);
    res.status(200).json({ data: payment });
  } catch (error) {
    next(error);
  }
}
