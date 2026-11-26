import { NextFunction, Response } from "express";
import { AppError } from "../errors/AppError";
import { AuthRequest } from "../middleware/authMiddleware";
import { getTripLicensePhoto, uploadTripLicensePhoto } from "../services/tripLicensePhotoService";

export async function uploadTripLicensePhotoController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    if (!req.file) throw new AppError("A driver license photo is required", 400);

    const data = await uploadTripLicensePhoto(req.params.tripId, req.user, req.file);
    res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
}

export async function serveTripLicensePhotoController(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    if (!req.user) throw new AppError("Unauthorized", 401);
    const file = await getTripLicensePhoto(req.params.tripId, req.params.fileName, req.user);
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Type", file.mimeType);
    res.status(200).send(file.fileData);
  } catch (error) {
    next(error);
  }
}
