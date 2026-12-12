"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.errorHandler = errorHandler;
const multer_1 = __importDefault(require("multer"));
const AppError_1 = require("../errors/AppError");
function errorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }
    if (err instanceof multer_1.default.MulterError) {
        res.status(400).json({ error: err.message, status: "error" });
        return;
    }
    if (err instanceof AppError_1.AppError) {
        res.status(err.statusCode).json({ error: err.message, status: "error" });
        return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error", status: "error" });
}
