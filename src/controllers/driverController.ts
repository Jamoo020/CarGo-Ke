import { NextFunction, Response } from "express";
import type { Express } from "express";
import { AppError } from "../errors/AppError";
import { AuthRequest } from "../middleware/authMiddleware";
import {
  getDriverVerificationPhoto,
  getMyDriverVerification,
  submitDriverVerification,
} from "../services/driverVerificationService";

export async function getMyDriverVerificationController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const data = await getMyDriverVerification(req.user);
    res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function submitDriverVerificationController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const licensePhoto = files?.licensePhoto?.[0];
    const idPhoto = files?.idPhoto?.[0];
    if (!licensePhoto || !idPhoto) {
      throw new AppError("Both license and ID photos are required", 400);
    }

    const data = await submitDriverVerification(
      req.user,
      { nationalId: req.body.nationalId, licenseNumber: req.body.licenseNumber },
      { licensePhoto, idPhoto },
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
