"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseDriverKycPhotoUrls = parseDriverKycPhotoUrls;
const AppError_1 = require("../errors/AppError");
function parseDriverKycPhotoUrls(value) {
    if (!value?.trim()) {
        return [];
    }
    if (!value.trimStart().startsWith("[")) {
        return [value];
    }
    let parsed;
    try {
        parsed = JSON.parse(value);
    }
    catch {
        throw new AppError_1.AppError("Stored driver verification photo metadata is invalid", 500);
    }
    if (!Array.isArray(parsed) || parsed.some((url) => typeof url !== "string" || !url)) {
        throw new AppError_1.AppError("Stored driver verification photo metadata is invalid", 500);
    }
    return parsed;
}
