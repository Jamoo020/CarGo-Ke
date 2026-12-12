"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const authMiddleware_1 = require("../middleware/authMiddleware");
const walletController_1 = require("../controllers/walletController");
const router = (0, express_1.Router)();
router.get("/trips/:tripId/wallet", authMiddleware_1.authenticate, walletController_1.getWalletForTrip);
router.post("/trips/:tripId/wallet/releases", authMiddleware_1.authenticate, walletController_1.releaseDriverFundsController);
exports.default = router;
