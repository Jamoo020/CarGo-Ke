import "dotenv/config";

export type RuntimeEnvironment = "development" | "test" | "production";
export type PaymentMode = "live" | "mock";
export type MpesaEnvironment = "sandbox" | "production";

export interface MpesaConfig {
  consumerKey: string;
  consumerSecret: string;
  passkey: string;
  shortcode: string;
  callbackUrl: string;
  environment: MpesaEnvironment;
  initiatorName: string;
  securityCredential: string;
  b2cResultUrl: string;
  b2cTimeoutUrl: string;
}

export function getMpesaLiveRefundsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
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

export function getMpesaLiveWithdrawalsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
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

export function getAllowMockPaymentsInProduction(env: NodeJS.ProcessEnv = process.env): boolean {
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

function getEnvVar(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function getOptionalEnvVar(name: string, defaultValue: string): string {
  const value = process.env[name];
  return value ? value : defaultValue;
}

export function getRuntimeEnvironment(value = process.env.NODE_ENV): RuntimeEnvironment {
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

function getSocketAllowedOrigins(
  environment: RuntimeEnvironment,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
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

function getPaymentMode(
  environment: RuntimeEnvironment,
  env: NodeJS.ProcessEnv,
  allowMockPaymentsInProduction: boolean,
): PaymentMode {
  const configuredMode = env.PAYMENT_MODE;
  if (!configuredMode && environment === "production") {
    throw new Error("PAYMENT_MODE must be explicitly set to live in production");
  }

  const paymentMode = configuredMode ?? "live";
  if (paymentMode !== "live" && paymentMode !== "mock") {
    throw new Error("PAYMENT_MODE must be either live or mock");
  }
  if (
    environment === "production" &&
    paymentMode !== "live" &&
    !(paymentMode === "mock" && allowMockPaymentsInProduction)
  ) {
    throw new Error("Mock payment mode is not allowed in production");
  }

  return paymentMode;
}

export interface AppConfig {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  environment: RuntimeEnvironment;
  socketAllowedOrigins: string[];
  paymentMode: PaymentMode;
  allowMockPaymentsInProduction: boolean;
  paymentProviderCurrency: string;
  mpesaLiveRefundsEnabled: boolean;
  mpesaLiveWithdrawalsEnabled: boolean;
  mpesa: MpesaConfig | null;
  googleMapsApiKey?: string;
  resendApiKey?: string;
  resendFromEmail?: string;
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
] as const;

function getRequiredMpesaEnvVar(name: (typeof MPESA_REQUIRED_ENV_VARS)[number], env: NodeJS.ProcessEnv): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

function validateMpesaCallbackUrl(name: string, value: string, runtimeEnvironment: RuntimeEnvironment): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid absolute URL`);
  }

  if (runtimeEnvironment === "production" && url.protocol !== "https:") {
    throw new Error(`${name} must use HTTPS in production`);
  }
}

export function getMpesaConfiguration(
  paymentMode: PaymentMode,
  runtimeEnvironment: RuntimeEnvironment,
  env: NodeJS.ProcessEnv,
): MpesaConfig | null {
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

export function isValidProductionPaymentWebhookSecret(secret: string): boolean {
  return secret.length >= 32 && secret.trim().length >= 32;
}

export function validateProductionEnvironment(
  environment: RuntimeEnvironment,
  env: NodeJS.ProcessEnv,
): void {
  if (environment !== "production") {
    return;
  }

  const jwtSecret = env.JWT_SECRET ?? "";
  if (jwtSecret.length < 32 || jwtSecret.trim().length < 32) {
    throw new Error("JWT_SECRET must be configured with at least 32 characters in production");
  }

  const allowMockPaymentsInProduction = getAllowMockPaymentsInProduction(env);
  if (
    env.PAYMENT_MODE !== "live" &&
    !(env.PAYMENT_MODE === "mock" && allowMockPaymentsInProduction)
  ) {
    throw new Error("PAYMENT_MODE must be explicitly set to live in production");
  }

  const currency = env.PAYMENT_PROVIDER_CURRENCY;
  if (!currency || !/^[A-Za-z]{3}$/.test(currency.trim())) {
    throw new Error("PAYMENT_PROVIDER_CURRENCY must be explicitly set to a 3-letter currency code in production");
  }

  const origins = getSocketAllowedOrigins(environment, env);
  for (const origin of origins) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new Error("SOCKET_ALLOWED_ORIGINS must contain valid HTTPS origins in production");
    }

    if (
      parsedOrigin.protocol !== "https:" ||
      parsedOrigin.origin !== origin ||
      origin === "*"
    ) {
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

export const config: AppConfig = {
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

export function getPaymentWebhookSecret(): string {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? "";
  if (config.environment === "production" && !isValidProductionPaymentWebhookSecret(secret)) {
    throw new Error("PAYMENT_WEBHOOK_SECRET must be configured with at least 32 characters in production");
  }
  return secret;
}

if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
  throw new Error("PORT must be a valid number");
}
