"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.config = void 0;
exports.getMpesaLiveRefundsEnabled = getMpesaLiveRefundsEnabled;
exports.getMpesaLiveWithdrawalsEnabled = getMpesaLiveWithdrawalsEnabled;
exports.getAllowMockPaymentsInProduction = getAllowMockPaymentsInProduction;
exports.getRuntimeEnvironment = getRuntimeEnvironment;
exports.getMpesaConfiguration = getMpesaConfiguration;
exports.isValidProductionPaymentWebhookSecret = isValidProductionPaymentWebhookSecret;
exports.validateProductionEnvironment = validateProductionEnvironment;
exports.getPaymentWebhookSecret = getPaymentWebhookSecret;
require("dotenv/config");
function getMpesaLiveRefundsEnabled(env = process.env) {
    const name = "MPESA_LIVE_REFUNDS_ENABLED";
    const value = env[name];
    if (value === undefined) {
        return false;
    }
    if (value.toLowerCase() === "true") {
        return true;
    }
    if (value.toLowerCase() === "false") {
        return false;
    }
    throw new Error(`${name} must be either true or false`);
}
function getMpesaLiveWithdrawalsEnabled(env = process.env) {
    const name = "MPESA_LIVE_WITHDRAWALS_ENABLED";
    const value = env[name];
    if (value === undefined) {
        return false;
    }
    if (value.toLowerCase() === "true") {
        return true;
    }
    if (value.toLowerCase() === "false") {
        return false;
    }
    throw new Error(`${name} must be either true or false`);
}
function getAllowMockPaymentsInProduction(env = process.env) {
    const name = "ALLOW_PRODUCTION_MOCK_PAYMENTS";
    const legacyName = "ALLOW_MOCK_PAYMENTS_IN_PRODUCTION";
    const configuredName = env[name] === undefined ? legacyName : name;
    const value = env[configuredName];
    if (value === undefined) {
        return false;
    }
    if (value.toLowerCase() === "true") {
        return true;
    }
    if (value.toLowerCase() === "false") {
        return false;
    }
    throw new Error(`${configuredName} must be either true or false`);
}
function getEnvVar(name) {
    const value = process.env[name];
    if (!value || !value.trim()) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
}
function getOptionalEnvVar(name, defaultValue) {
    const value = process.env[name];
    return value ? value : defaultValue;
}
function getRuntimeEnvironment(value = process.env.NODE_ENV) {
    if (value === "development" || value === "test" || value === "production") {
        return value;
    }
    throw new Error("NODE_ENV must be explicitly set to development, test, or production");
}
const DEFAULT_SOCKET_ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
];
function getSocketAllowedOrigins(environment, env = process.env) {
    const configuredOrigins = env.SOCKET_ALLOWED_ORIGINS;
    if (configuredOrigins) {
        const origins = configuredOrigins.split(",").map((origin) => origin.trim()).filter(Boolean);
        if (origins.length > 0) {
            return origins;
        }
    }
    if (environment === "production") {
        throw new Error("Missing required environment variable: SOCKET_ALLOWED_ORIGINS");
    }
    return DEFAULT_SOCKET_ALLOWED_ORIGINS;
}
function getPaymentMode(environment, env, allowMockPaymentsInProduction) {
    const configuredMode = env.PAYMENT_MODE;
    if (!configuredMode && environment === "production") {
        throw new Error("PAYMENT_MODE must be explicitly set to live in production");
    }
    const paymentMode = configuredMode ?? "live";
    if (paymentMode !== "live" && paymentMode !== "mock") {
        throw new Error("PAYMENT_MODE must be either live or mock");
    }
    if (environment === "production" &&
        paymentMode !== "live" &&
        !(paymentMode === "mock" && allowMockPaymentsInProduction)) {
        throw new Error("Mock payment mode is not allowed in production");
    }
    return paymentMode;
}
const MPESA_REQUIRED_ENV_VARS = [
    "MPESA_CONSUMER_KEY",
    "MPESA_CONSUMER_SECRET",
    "MPESA_PASSKEY",
    "MPESA_SHORTCODE",
    "MPESA_CALLBACK_URL",
    "MPESA_ENVIRONMENT",
    "MPESA_INITIATOR_NAME",
    "MPESA_SECURITY_CREDENTIAL",
    "MPESA_B2C_RESULT_URL",
    "MPESA_B2C_TIMEOUT_URL",
];
function getRequiredMpesaEnvVar(name, env) {
    const value = env[name]?.trim();
    if (!value) {
        throw new Error(`Missing required environment variable: ${name}`);
    }
    return value;
}
function validateMpesaCallbackUrl(name, value, runtimeEnvironment) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new Error(`${name} must be a valid absolute URL`);
    }
    if (runtimeEnvironment === "production" && url.protocol !== "https:") {
        throw new Error(`${name} must use HTTPS in production`);
    }
}
function getMpesaConfiguration(paymentMode, runtimeEnvironment, env) {
    if (paymentMode === "mock") {
        return null;
    }
    const mpesaEnvironment = getRequiredMpesaEnvVar("MPESA_ENVIRONMENT", env);
    if (mpesaEnvironment !== "sandbox" && mpesaEnvironment !== "production") {
        throw new Error("MPESA_ENVIRONMENT must be either sandbox or production");
    }
    if (runtimeEnvironment === "production" && mpesaEnvironment !== "production") {
        throw new Error("MPESA_ENVIRONMENT must be production in production");
    }
    const callbackUrl = getRequiredMpesaEnvVar("MPESA_CALLBACK_URL", env);
    const b2cResultUrl = getRequiredMpesaEnvVar("MPESA_B2C_RESULT_URL", env);
    const b2cTimeoutUrl = getRequiredMpesaEnvVar("MPESA_B2C_TIMEOUT_URL", env);
    validateMpesaCallbackUrl("MPESA_CALLBACK_URL", callbackUrl, runtimeEnvironment);
    validateMpesaCallbackUrl("MPESA_B2C_RESULT_URL", b2cResultUrl, runtimeEnvironment);
    validateMpesaCallbackUrl("MPESA_B2C_TIMEOUT_URL", b2cTimeoutUrl, runtimeEnvironment);
    const shortcode = getRequiredMpesaEnvVar("MPESA_SHORTCODE", env);
    if (!/^\d+$/.test(shortcode)) {
        throw new Error("MPESA_SHORTCODE must contain only digits");
    }
    return {
        consumerKey: getRequiredMpesaEnvVar("MPESA_CONSUMER_KEY", env),
        consumerSecret: getRequiredMpesaEnvVar("MPESA_CONSUMER_SECRET", env),
        passkey: getRequiredMpesaEnvVar("MPESA_PASSKEY", env),
        shortcode,
        callbackUrl,
        environment: mpesaEnvironment,
        initiatorName: getRequiredMpesaEnvVar("MPESA_INITIATOR_NAME", env),
        securityCredential: getRequiredMpesaEnvVar("MPESA_SECURITY_CREDENTIAL", env),
        b2cResultUrl,
        b2cTimeoutUrl,
    };
}
function isValidProductionPaymentWebhookSecret(secret) {
    return secret.length >= 32 && secret.trim().length >= 32;
}
function validateProductionEnvironment(environment, env) {
    if (environment !== "production") {
        return;
    }
    const jwtSecret = env.JWT_SECRET ?? "";
    if (jwtSecret.length < 32 || jwtSecret.trim().length < 32) {
        throw new Error("JWT_SECRET must be configured with at least 32 characters in production");
    }
    const allowMockPaymentsInProduction = getAllowMockPaymentsInProduction(env);
    if (env.PAYMENT_MODE !== "live" &&
        !(env.PAYMENT_MODE === "mock" && allowMockPaymentsInProduction)) {
        throw new Error("PAYMENT_MODE must be explicitly set to live in production");
    }
    const currency = env.PAYMENT_PROVIDER_CURRENCY;
    if (!currency || !/^[A-Za-z]{3}$/.test(currency.trim())) {
        throw new Error("PAYMENT_PROVIDER_CURRENCY must be explicitly set to a 3-letter currency code in production");
    }
    const origins = getSocketAllowedOrigins(environment, env);
    for (const origin of origins) {
        let parsedOrigin;
        try {
            parsedOrigin = new URL(origin);
        }
        catch {
            throw new Error("SOCKET_ALLOWED_ORIGINS must contain valid HTTPS origins in production");
        }
        if (parsedOrigin.protocol !== "https:" ||
            parsedOrigin.origin !== origin ||
            origin === "*") {
            throw new Error("SOCKET_ALLOWED_ORIGINS must contain valid HTTPS origins in production");
        }
    }
    if (!isValidProductionPaymentWebhookSecret(env.PAYMENT_WEBHOOK_SECRET ?? "")) {
        throw new Error("PAYMENT_WEBHOOK_SECRET must be configured with at least 32 characters in production");
    }
    if (env.PAYMENT_MODE === "live") {
        getMpesaConfiguration("live", environment, env);
    }
}
const environment = getRuntimeEnvironment();
const allowMockPaymentsInProduction = getAllowMockPaymentsInProduction(process.env);
const paymentMode = getPaymentMode(environment, process.env, allowMockPaymentsInProduction);
exports.config = {
    port: Number(getOptionalEnvVar("PORT", "4000")),
    databaseUrl: getEnvVar("DATABASE_URL"),
    jwtSecret: getEnvVar("JWT_SECRET"),
    environment,
    socketAllowedOrigins: getSocketAllowedOrigins(environment),
    paymentMode,
    allowMockPaymentsInProduction,
    paymentProviderCurrency: getOptionalEnvVar("PAYMENT_PROVIDER_CURRENCY", "KES").trim().toUpperCase(),
    mpesaLiveRefundsEnabled: getMpesaLiveRefundsEnabled(process.env),
    mpesaLiveWithdrawalsEnabled: getMpesaLiveWithdrawalsEnabled(process.env),
    mpesa: getMpesaConfiguration(paymentMode, environment, process.env),
    googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY,
    resendApiKey: process.env.RESEND_API_KEY?.trim() || undefined,
    resendFromEmail: process.env.RESEND_FROM_EMAIL?.trim() || undefined,
};
validateProductionEnvironment(environment, process.env);
function getPaymentWebhookSecret() {
    const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? "";
    if (exports.config.environment === "production" && !isValidProductionPaymentWebhookSecret(secret)) {
        throw new Error("PAYMENT_WEBHOOK_SECRET must be configured with at least 32 characters in production");
    }
    return secret;
}
if (!Number.isInteger(exports.config.port) || exports.config.port < 1 || exports.config.port > 65535) {
    throw new Error("PORT must be a valid number");
}
