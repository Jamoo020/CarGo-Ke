import { randomBytes } from "crypto";
import multer from "multer";
import { ErrorRequestHandler, RequestHandler, Router } from "express";
import { authenticate } from "../middleware/authMiddleware";
import { AppError } from "../errors/AppError";
import {
  createDisputeController,
  getDisputeController,
  serveDisputeEvidenceController,
  updateDisputeController,
  uploadDisputeEvidenceController,
} from "../controllers/disputeController";
import { validateCreateDispute, validateUpdateDispute } from "../middleware/validateRequest";
import { validateMagicBytes } from "../services/inspectionPhotoService";
import { cleanupDisputeEvidenceTempFile } from "../services/disputeEvidenceService";
import { storageService } from "../services/storageService";

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, callback) => {
      try {
        callback(null, storageService.getInspectionTempDirectory());
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)), "");
      }
    },
    filename: (_req, _file, callback) => {
      callback(null, `${randomBytes(16).toString("hex")}.upload`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (new Set(["image/jpeg", "image/png", "image/webp"]).has(file.mimetype)) {
      callback(null, true);
      return;
    }
    callback(new AppError("Unsupported file type. Upload JPG, PNG, or WebP images only.", 400));
  },
});

const validateEvidenceMagicBytes: RequestHandler = async (req, _res, next) => {
  try {
    if (req.file) {
      await validateMagicBytes(req.file.path, req.file.size, req.file.mimetype);
    }
    next();
  } catch (error) {
    next(error);
  }
};

const router = Router();

router.post("/trips/:tripId/disputes", authenticate, validateCreateDispute, createDisputeController);
router.get("/disputes/:disputeId", authenticate, getDisputeController);
router.patch("/disputes/:disputeId", authenticate, validateUpdateDispute, updateDisputeController);
router.post(
  "/disputes/:disputeId/evidence",
  authenticate,
  upload.single("file"),
  validateEvidenceMagicBytes,
  uploadDisputeEvidenceController,
);
router.get(
  "/disputes/:disputeId/evidence/:fileName",
  authenticate,
  serveDisputeEvidenceController,
);

const cleanupTemporaryUploadOnError: ErrorRequestHandler = (error, req, _res, next) => {
  const uploadedFile = req.file;
  if (uploadedFile?.path) {
    void cleanupDisputeEvidenceTempFile(uploadedFile.path).catch((cleanupError: unknown) => {
      console.error("[DisputeEvidence] Temporary upload cleanup failed", cleanupError);
    });
  }
  next(error);
};

router.use(cleanupTemporaryUploadOnError);

export default router;
