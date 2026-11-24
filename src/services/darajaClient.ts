import axios, { AxiosError, AxiosResponse } from "axios";
import { randomUUID } from "crypto";
import { config, MpesaConfig } from "../config";
import { AppError } from "../errors/AppError";

const REQUEST_TIMEOUT_MS = 15_000;

export interface StkPushInput {
  amount: number;
  phoneNumber: string;
  accountReference: string;
  transactionDescription: string;
}

export interface StkPushResult {
  checkoutRequestId: string;
  merchantRequestId: string;
  responseCode: string;
  responseDescription: string;
  customerMessage?: string;
  amount: number;
}

export interface B2CPayoutInput {
  amount: number;
  phoneNumber: string;
  remarks: string;
  occasion?: string;
}

export interface B2CPayoutResult {
  conversationId: string;
  originatorConversationId: string;
  responseCode: string;
  responseDescription: string;
  amount: number;
}

export interface StkPushQueryResult {
  checkoutRequestId: string;
  merchantRequestId?: string;
  resultCode: number | null;
  resultDescription?: string;
}

interface DarajaOAuthResponse {
  access_token?: unknown;
  expires_in?: unknown;
}

interface DarajaStkResponse {
  CheckoutRequestID?: unknown;
  MerchantRequestID?: unknown;
  ResponseCode?: unknown;
  ResponseDescription?: unknown;
  CustomerMessage?: unknown;
}

interface DarajaB2CResponse {
  ConversationID?: unknown;
  OriginatorConversationID?: unknown;
  ResponseCode?: unknown;
  ResponseDescription?: unknown;
}

interface DarajaStkQueryResponse {
  CheckoutRequestID?: unknown;
  MerchantRequestID?: unknown;
  ResultCode?: unknown;
  ResultDesc?: unknown;
}

let cachedAccessToken: { value: string; expiresAt: number } | undefined;
let tokenRequest: Promise<string> | undefined;

function getMpesaConfig(): MpesaConfig {
  if (!config.mpesa) {
    throw new AppError("Daraja integration is unavailable in mock payment mode", 400);
  }
  return config.mpesa;
}

export function roundMpesaAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError("M-Pesa amount must be a positive finite number", 400);
  }

  const roundedAmount = Math.round(amount);
  if (roundedAmount < 1) {
    throw new AppError("M-Pesa amount must round to at least one shilling", 400);
  }
  return roundedAmount;
}

export function normalizeMpesaPhoneNumber(phoneNumber: string): string {
  const digits = phoneNumber.replace(/\D/g, "");
  const normalized = digits.startsWith("0") ? `254${digits.slice(1)}` : digits;
  if (!/^254[17]\d{8}$/.test(normalized)) {
    throw new AppError("Enter a valid Kenyan M-Pesa phone number", 400);
  }
  return normalized;
}

function getBaseUrl(mpesa: MpesaConfig): string {
  return mpesa.environment === "sandbox"
    ? "https://sandbox.safaricom.co.ke"
    : "https://api.safaricom.co.ke";
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new AppError(`Daraja response is missing ${field}`, 502);
  }
  return value;
}

function responseCode(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new AppError("Daraja response is missing ResponseCode", 502);
  }
  return String(value);
}

function formatDarajaTimestamp(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const getPart = (type: string) => parts.find((part) => part.type === type)?.value ?? "";

  return `${getPart("year")}${getPart("month")}${getPart("day")}${getPart("hour")}${getPart("minute")}${getPart("second")}`;
}

function parseResponse<T>(response: AxiosResponse<T>): T {
  if (response.data === null || typeof response.data !== "object") {
    throw new AppError("Daraja returned an invalid response", 502);
  }
  return response.data;
}

function throwProviderError(operation: string, error: unknown): never {
  if (!axios.isAxiosError(error)) {
    throw error;
  }

  const status = (error as AxiosError).response?.status;
  const statusMessage = status ? ` (HTTP ${status})` : "";
  throw new AppError(`Daraja ${operation} request failed${statusMessage}`, 502);
}

async function getAccessToken(mpesa: MpesaConfig): Promise<string> {
  if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now()) {
    return cachedAccessToken.value;
  }
  if (tokenRequest) {
    return tokenRequest;
  }

  tokenRequest = (async () => {
    const url = `${getBaseUrl(mpesa)}/oauth/v1/generate`;
    let response: AxiosResponse<DarajaOAuthResponse>;
    try {
      response = await axios.get<DarajaOAuthResponse>(url, {
        params: { grant_type: "client_credentials" },
        auth: {
          username: mpesa.consumerKey,
          password: mpesa.consumerSecret,
        },
        timeout: REQUEST_TIMEOUT_MS,
      });
    } catch (error) {
      throwProviderError("OAuth", error);
    }

    const body = parseResponse(response);
    const accessToken = requiredString(body.access_token, "access_token");
    const expiresInSeconds = Number(body.expires_in);
    if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
      throw new AppError("Daraja OAuth response has an invalid expiry", 502);
    }

    cachedAccessToken = {
      value: accessToken,
      expiresAt: Date.now() + Math.max(0, expiresInSeconds - 30) * 1000,
    };
    return accessToken;
  })();

  try {
    return await tokenRequest;
  } finally {
    tokenRequest = undefined;
  }
}

async function postDaraja<T>(
  mpesa: MpesaConfig,
  path: string,
  body: Record<string, string | number>,
  operation: string,
): Promise<T> {
  const accessToken = await getAccessToken(mpesa);
  try {
    const response = await axios.post<T>(`${getBaseUrl(mpesa)}${path}`, body, {
      headers: { Authorization: `Bearer ${accessToken}` },
      timeout: REQUEST_TIMEOUT_MS,
    });
    return parseResponse(response);
  } catch (error) {
    throwProviderError(operation, error);
  }
}

export async function initiateStkPush(input: StkPushInput): Promise<StkPushResult> {
  const amount = roundMpesaAmount(input.amount);
  const phoneNumber = normalizeMpesaPhoneNumber(input.phoneNumber);

  if (config.paymentMode === "mock") {
    return {
      checkoutRequestId: `MOCK-${randomUUID()}`,
      merchantRequestId: `MOCK-${randomUUID()}`,
      responseCode: "0",
      responseDescription: "Mock STK push accepted",
      customerMessage: "Mock STK push accepted",
      amount,
    };
  }

  const mpesa = getMpesaConfig();
  const timestamp = formatDarajaTimestamp();
  const password = Buffer.from(`${mpesa.shortcode}${mpesa.passkey}${timestamp}`).toString("base64");
  const response = await postDaraja<DarajaStkResponse>(
    mpesa,
    "/mpesa/stkpush/v1/processrequest",
    {
      BusinessShortCode: mpesa.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: "CustomerPayBillOnline",
      Amount: amount,
      PartyA: phoneNumber,
      PartyB: mpesa.shortcode,
      PhoneNumber: phoneNumber,
      CallBackURL: mpesa.callbackUrl,
      AccountReference: input.accountReference,
      TransactionDesc: input.transactionDescription,
    },
    "STK Push",
  );

  const code = responseCode(response.ResponseCode);
  if (code !== "0") {
    throw new AppError("Daraja did not accept the STK Push request", 502);
  }

  return {
    checkoutRequestId: requiredString(response.CheckoutRequestID, "CheckoutRequestID"),
    merchantRequestId: requiredString(response.MerchantRequestID, "MerchantRequestID"),
    responseCode: code,
    responseDescription: requiredString(response.ResponseDescription, "ResponseDescription"),
    customerMessage:
      typeof response.CustomerMessage === "string" ? response.CustomerMessage : undefined,
    amount,
  };
}

export async function initiateB2CPayout(input: B2CPayoutInput): Promise<B2CPayoutResult> {
  const amount = roundMpesaAmount(input.amount);
  const phoneNumber = normalizeMpesaPhoneNumber(input.phoneNumber);

  if (config.paymentMode === "mock") {
    return {
      conversationId: `MOCK-${randomUUID()}`,
      originatorConversationId: `MOCK-${randomUUID()}`,
      responseCode: "0",
      responseDescription: "Mock B2C payout accepted",
      amount,
    };
  }

  const mpesa = getMpesaConfig();
  const response = await postDaraja<DarajaB2CResponse>(
    mpesa,
    "/mpesa/b2c/v3/paymentrequest",
    {
      InitiatorName: mpesa.initiatorName,
      SecurityCredential: mpesa.securityCredential,
      CommandID: "BusinessPayment",
      Amount: amount,
      PartyA: mpesa.shortcode,
      PartyB: phoneNumber,
      Remarks: input.remarks,
      QueueTimeOutURL: mpesa.b2cTimeoutUrl,
      ResultURL: mpesa.b2cResultUrl,
      Occasion: input.occasion ?? "",
    },
    "B2C",
  );

  const code = responseCode(response.ResponseCode);
  if (code !== "0") {
    throw new AppError("Daraja did not accept the B2C payout request", 502);
  }

  return {
    conversationId: requiredString(response.ConversationID, "ConversationID"),
    originatorConversationId: requiredString(
      response.OriginatorConversationID,
      "OriginatorConversationID",
    ),
    responseCode: code,
    responseDescription: requiredString(response.ResponseDescription, "ResponseDescription"),
    amount,
  };
}

export async function queryStkPushStatus(checkoutRequestId: string): Promise<StkPushQueryResult> {
  const normalizedCheckoutRequestId = checkoutRequestId.trim();
  if (!normalizedCheckoutRequestId) {
    throw new AppError("CheckoutRequestID is required for an M-Pesa status query", 400);
  }

  if (config.paymentMode === "mock") {
    return {
      checkoutRequestId: normalizedCheckoutRequestId,
      resultCode: 0,
      resultDescription: "Mock payment confirmed",
    };
  }

  const mpesa = getMpesaConfig();
  const timestamp = formatDarajaTimestamp();
  const password = Buffer.from(`${mpesa.shortcode}${mpesa.passkey}${timestamp}`).toString("base64");
  const response = await postDaraja<DarajaStkQueryResponse>(
    mpesa,
    "/mpesa/stkpushquery/v1/query",
    {
      BusinessShortCode: mpesa.shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: normalizedCheckoutRequestId,
    },
    "STK status query",
  );

  const resultCodeValue = response.ResultCode;
  const resultCode =
    resultCodeValue === undefined || resultCodeValue === null || resultCodeValue === ""
      ? null
      : Number(resultCodeValue);
  if (resultCode !== null && !Number.isInteger(resultCode)) {
    throw new AppError("Daraja status query returned an invalid ResultCode", 502);
  }

  return {
    checkoutRequestId: requiredString(response.CheckoutRequestID, "CheckoutRequestID"),
    merchantRequestId:
      typeof response.MerchantRequestID === "string" ? response.MerchantRequestID : undefined,
    resultCode,
    resultDescription:
      typeof response.ResultDesc === "string" ? response.ResultDesc : undefined,
  };
}
