"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authMiddleware_1 = require("../middleware/authMiddleware");
const validateRequest_1 = require("../middleware/validateRequest");
const refundController_1 = require("../controllers/refundController");
const router = (0, express_1.Router)();
router.post("/trips/:tripId/refunds", authMiddleware_1.authenticate, validateRequest_1.validateCreateRefund, refundController_1.createRefundController);
exports.default = router;
