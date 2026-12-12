"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const path_1 = __importDefault(require("path"));
const config_1 = require("./config");
const authRoutes_1 = __importDefault(require("./routes/authRoutes"));
const usersRoutes_1 = __importDefault(require("./routes/usersRoutes"));
const transportRequestRoutes_1 = __importDefault(require("./routes/transportRequestRoutes"));
const quoteRoutes_1 = __importDefault(require("./routes/quoteRoutes"));
const paymentRoutes_1 = __importDefault(require("./routes/paymentRoutes"));
const refundRoutes_1 = __importDefault(require("./routes/refundRoutes"));
const walletRoutes_1 = __importDefault(require("./routes/walletRoutes"));
const tripRoutes_1 = __importDefault(require("./routes/tripRoutes"));
const inspectionRoutes_1 = __importDefault(require("./routes/inspectionRoutes"));
const driverRoutes_1 = __importDefault(require("./routes/driverRoutes"));
const trackingRoutes_1 = __importDefault(require("./routes/trackingRoutes"));
const disputeRoutes_1 = __importDefault(require("./routes/disputeRoutes"));
const adminRoutes_1 = __importDefault(require("./routes/adminRoutes"));
const errorHandler_1 = require("./middleware/errorHandler");
const app = (0, express_1.default)();
app.set("trust proxy", 1);
app.use((req, res, next) => {
    const origin = req.get("Origin");
    if (origin && config_1.config.socketAllowedOrigins.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With");
        res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    if (origin) {
        res.vary("Origin");
    }
    if (req.method === "OPTIONS") {
        res.status(204).end();
        return;
    }
    next();
});
// Custom JSON parser middleware that skips multipart requests
app.use((req, res, next) => {
    const contentType = req.get("content-type") || "";
    if (contentType.includes("multipart/form-data")) {
        return next();
    }
    express_1.default.json({
        verify: (req, _res, buf) => {
            req.rawBody = buf.toString("utf8");
        },
    })(req, res, next);
});
app.use("/api/auth", authRoutes_1.default);
app.use("/api/users", usersRoutes_1.default);
app.use("/api/transport-requests", transportRequestRoutes_1.default);
app.use("/api", quoteRoutes_1.default);
app.use("/api", paymentRoutes_1.default);
app.use("/api", refundRoutes_1.default);
app.use("/api", walletRoutes_1.default);
app.use("/api", tripRoutes_1.default);
app.use("/api", inspectionRoutes_1.default);
app.use("/api", driverRoutes_1.default);
app.use("/api", trackingRoutes_1.default);
app.use("/api", disputeRoutes_1.default);
app.use("/api/admin", adminRoutes_1.default);
app.get("/health", (req, res) => {
    res.status(200).json({ status: "ok", environment: config_1.config.environment });
});
if (config_1.config.environment === "production") {
    const frontendDistPath = path_1.default.resolve(__dirname, "..", "frontend", "dist");
    const serveFrontendAsset = express_1.default.static(frontendDistPath);
    app.use((req, res, next) => {
        if (req.path === "/api" || req.path.startsWith("/api/")) {
            return next();
        }
        return serveFrontendAsset(req, res, next);
    });
    app.get("*", (req, res, next) => {
        if (req.path === "/api" || req.path.startsWith("/api/")) {
            return next();
        }
        res.sendFile(path_1.default.join(frontendDistPath, "index.html"), (error) => {
            if (error) {
                next(error);
            }
        });
    });
}
app.use((req, res) => {
    res.status(404).json({ error: "Not found", status: "error" });
});
app.use(errorHandler_1.errorHandler);
exports.default = app;
