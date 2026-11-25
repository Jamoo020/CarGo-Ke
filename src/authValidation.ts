import { AppError } from "./errors/AppError";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PASSWORD_BYTES = 72;

function validateEmail(value: unknown): string {
  if (typeof value !== "string") {
    throw new AppError("Invalid input types", 400);
  }

  const email = value.trim();
  if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new AppError("Invalid email address", 400);
  }

  return email;
}

export function validateEmailInput(value: unknown): string {
  return validateEmail(value);
}

export function normalizeKenyanPhoneNumber(
  value: unknown,
  errorMessage = "Enter a valid Kenyan mobile phone number",
): string {
  if (typeof value !== "string") {
    throw new AppError(errorMessage, 400);
  }

  const digits = value.replace(/\D/g, "");
  const normalized = digits.startsWith("0") ? `254${digits.slice(1)}` : digits;
  if (!/^254[17]\d{8}$/.test(normalized)) {
    throw new AppError(errorMessage, 400);
  }
  return normalized;
}

function validatePasswordType(value: unknown): string {
  if (typeof value !== "string") {
    throw new AppError("Invalid input types", 400);
  }
  return value;
}

export function validateNewPasswordInput(value: unknown): string {
  const password = validatePasswordType(value);
  if (Array.from(password).length < 8) {
    throw new AppError("Password must be at least 8 characters", 400);
  }
  validatePasswordByteLimit(password);
  return password;
}

function validatePasswordByteLimit(password: string): void {
  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    throw new AppError("Password must not exceed 72 UTF-8 bytes", 400);
  }
}

export function validateRegistrationInput(
  email: unknown,
  password: unknown,
  fullName: unknown,
) {
  const validatedEmail = validateEmail(email);
  const validatedPassword = validateNewPasswordInput(password);

  let validatedFullName: string | undefined;
  if (fullName !== undefined) {
    if (typeof fullName !== "string" || !fullName.trim()) {
      throw new AppError("fullName must be a non-empty string when provided", 400);
    }
    validatedFullName = fullName.trim();
  }

  return {
    email: validatedEmail,
    password: validatedPassword,
    fullName: validatedFullName,
  };
}

export function validateLoginInput(email: unknown, password: unknown) {
  const validatedEmail = validateEmail(email);
  const validatedPassword = validatePasswordType(password);

  if (!validatedPassword) {
    throw new AppError("email and password are required", 400);
  }
  validatePasswordByteLimit(validatedPassword);

  return { email: validatedEmail, password: validatedPassword };
}
