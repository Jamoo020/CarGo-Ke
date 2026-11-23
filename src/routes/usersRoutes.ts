import { Router } from "express";
import { deleteMe } from "../controllers/authController";
import { authenticate } from "../middleware/authMiddleware";

const router = Router();

router.delete("/me", authenticate, deleteMe);

export default router;
