"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateEmailInput = validateEmailInput;
exports.normalizeKenyanPhoneNumber = normalizeKenyanPhoneNumber;
exports.validateNewPasswordInput = validateNewPasswordInput;
exports.validateRegistrationInput = validateRegistrationInput;
exports.validateLoginInput = validateLoginInput;
const AppError_1 = require("./errors/AppError");
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PASSWORD_BYTES = 72;
function validateEmail(value) {
    if (typeof value !== "string") {
        throw new AppError_1.AppError("Invalid input types", 400);
    }
    const email = value.trim();
    if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
        throw new AppError_1.AppError("Invalid email address", 400);
    }
    return email;
}
function validateEmailInput(value) {
    return validateEmail(value);
}
function normalizeKenyanPhoneNumber(value, errorMessage = "Enter a valid Kenyan mobile phone number") {
    if (typeof value !== "string") {
        throw new AppError_1.AppError(errorMessage, 400);
    }
    const digits = value.replace(/\D/g, "");
    const normalized = digits.startsWith("0") ? `254${digits.slice(1)}` : digits;
    if (!/^254[17]\d{8}$/.test(normalized)) {
        throw new AppError_1.AppError(errorMessage, 400);
    }
    return normalized;
}
function validatePasswordType(value) {
    if (typeof value !== "string") {
        throw new AppError_1.AppError("Invalid input types", 400);
    }
    return value;
}
function validateNewPasswordInput(value) {
    const password = validatePasswordType(value);
    if (Array.from(password).length < 8) {
        throw new AppError_1.AppError("Password must be at least 8 characters", 400);
    }
    validatePasswordByteLimit(password);
    return password;
}
function validatePasswordByteLimit(password) {
    if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
        throw new AppError_1.AppError("Password must not exceed 72 UTF-8 bytes", 400);
    }
}
function validateRegistrationInput(email, password, fullName) {
    const validatedEmail = validateEmail(email);
    const validatedPassword = validateNewPasswordInput(password);
    let validatedFullName;
    if (fullName !== undefined) {
        if (typeof fullName !== "string" || !fullName.trim()) {
            throw new AppError_1.AppError("fullName must be a non-empty string when provided", 400);
        }
        validatedFullName = fullName.trim();
    }
    return {
        email: validatedEmail,
        password: validatedPassword,
        fullName: validatedFullName,
    };
}
function validateLoginInput(email, password) {
    const validatedEmail = validateEmail(email);
    const validatedPassword = validatePasswordType(password);
    if (!validatedPassword) {
        throw new AppError_1.AppError("email and password are required", 400);
    }
    validatePasswordByteLimit(validatedPassword);
    return { email: validatedEmail, password: validatedPassword };
}
