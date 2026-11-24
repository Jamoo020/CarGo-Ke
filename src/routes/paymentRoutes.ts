import { Router } from "express";
import { authenticate } from "../middleware/authMiddleware";
import {
  createPayment,
  confirmPayment,
  getPaymentById,
  getPaymentForTrip,
  mpesaPaymentCallback,
  paymentWebhook,
  simulateMockPaymentSuccess,
} from "../controllers/paymentController";
import { validateConfirmPayment } from "../middleware/validateRequest";
import {
  paymentInitiationRateLimiter,
  paymentWebhookRateLimiter,
} from "../middleware/rateLimitMiddleware";

const router = Router();

router.post(
  "/trips/:tripId/payments",
  paymentInitiationRateLimiter,
  authenticate,
  createPayment,
);
router.post("/payments/:paymentId/confirm", authenticate, validateConfirmPayment, confirmPayment);
router.post(
  "/payments/:paymentId/mock-mpesa-success",
  paymentInitiationRateLimiter,
  authenticate,
  simulateMockPaymentSuccess,
);
router.post("/payments/mpesa-callback", paymentWebhookRateLimiter, mpesaPaymentCallback);
router.post("/payments/webhook", paymentWebhookRateLimiter, paymentWebhook);
router.get("/payments/:paymentId", authenticate, getPaymentById);
router.get("/trips/:tripId/payments", authenticate, getPaymentForTrip);

export default router;
