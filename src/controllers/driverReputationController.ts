import { NextFunction, Response } from "express";
import { AppError } from "../errors/AppError";
import { AuthRequest } from "../middleware/authMiddleware";
import { getDriverReputation } from "../services/driverReputationService";

export async function getDriverReputationController(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) {
  try {
    if (!req.user) {
      throw new AppError("Unauthorized", 401);
    }

    const data = await getDriverReputation(req.params.driverId);
    res.status(200).json({ data });
  } catch (error) {
    next(error);
  }
}
