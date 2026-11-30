import { NextFunction, Response } from "express";
import { AppError } from "../errors/AppError";
import { AuthRequest } from "../middleware/authMiddleware";
import {
  getDriverVerificationPhoto,
  getMyDriverVerification,
  submitDriverVerification,
} from "../services/driverVerificationService";
import {
  getMyDriverWallet,
  withdrawDriverFunds,
} from "../services/driverWalletService";

export async function getMyDriverVerificationController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const data = await getMyDriverVerification(req.user);
    res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function getMyDriverWalletController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const data = await getMyDriverWallet(req.user);
    res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function withdrawDriverFundsController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const data = await withdrawDriverFunds(req.user, {
      amount: req.body?.amount,
      phoneNumber: req.body?.phoneNumber,
      idempotencyKey: req.body?.idempotencyKey,
    });
    res.status(202).json({
      data: {
        id: data.id,
        amount: Number(data.amount),
        note: data.note,
        mpesaPayoutStatus: data.mpesaPayoutStatus,
        mpesaFailureReason: data.mpesaFailureReason,
        createdAt: data.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
}

export async function submitDriverVerificationController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const licensePhotos = files?.licensePhoto ?? [];
    const idPhotos = files?.idPhoto ?? [];
    if (licensePhotos.length !== 2 || idPhotos.length !== 2) {
      throw new AppError("Two license photos and two ID photos are required", 400);
    }

    const data = await submitDriverVerification(
      req.user,
      { nationalId: req.body.nationalId, licenseNumber: req.body.licenseNumber },
      { licensePhotos, idPhotos },
    );
    res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function serveDriverVerificationPhotoController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const file = await getDriverVerificationPhoto(req.params.driverId, req.params.fileName, req.user);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", file.mimeType);
    res.status(200).send(file.fileData);
  } catch (error) {
    next(error);
  }
}
