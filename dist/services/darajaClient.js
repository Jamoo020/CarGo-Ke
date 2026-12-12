"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.roundMpesaAmount = roundMpesaAmount;
exports.normalizeMpesaPhoneNumber = normalizeMpesaPhoneNumber;
exports.initiateStkPush = initiateStkPush;
exports.initiateB2CPayout = initiateB2CPayout;
exports.queryStkPushStatus = queryStkPushStatus;
const axios_1 = __importDefault(require("axios"));
const crypto_1 = require("crypto");
const config_1 = require("../config");
const AppError_1 = require("../errors/AppError");
const authValidation_1 = require("../authValidation");
const REQUEST_TIMEOUT_MS = 15000;
let cachedAccessToken;
let tokenRequest;
function getMpesaConfig() {
    if (!config_1.config.mpesa) {
        throw new AppError_1.AppError("Daraja integration is unavailable in mock payment mode", 400);
    }
    return config_1.config.mpesa;
}
function roundMpesaAmount(amount) {
    if (!Number.isFinite(amount) || amount <= 0) {
        throw new AppError_1.AppError("M-Pesa amount must be a positive finite number", 400);
    }
    const roundedAmount = Math.round(amount);
    if (roundedAmount < 1) {
        throw new AppError_1.AppError("M-Pesa amount must round to at least one shilling", 400);
    }
    return roundedAmount;
}
function normalizeMpesaPhoneNumber(phoneNumber) {
    return (0, authValidation_1.normalizeKenyanPhoneNumber)(phoneNumber, "Enter a valid Kenyan M-Pesa phone number");
}
function getBaseUrl(mpesa) {
    return mpesa.environment === "sandbox"
        ? "https://sandbox.safaricom.co.ke"
        : "https://api.safaricom.co.ke";
}
function requiredString(value, field) {
    if (typeof value !== "string" || !value.trim()) {
        throw new AppError_1.AppError(`Daraja response is missing ${field}`, 502);
    }
    return value;
}
function responseCode(value) {
    if (typeof value !== "string" && typeof value !== "number") {
        throw new AppError_1.AppError("Daraja response is missing ResponseCode", 502);
    }
    return String(value);
}
function formatDarajaTimestamp(date = new Date()) {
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
    const getPart = (type) => parts.find((part) => part.type === type)?.value ?? "";
    return `${getPart("year")}${getPart("month")}${getPart("day")}${getPart("hour")}${getPart("minute")}${getPart("second")}`;
}
function parseResponse(response) {
    if (response.data === null || typeof response.data !== "object") {
        throw new AppError_1.AppError("Daraja returned an invalid response", 502);
    }
    return response.data;
}
function throwProviderError(operation, error) {
    if (!axios_1.default.isAxiosError(error)) {
        throw error;
    }
    const status = error.response?.status;
    const statusMessage = status ? ` (HTTP ${status})` : "";
    throw new AppError_1.AppError(`Daraja ${operation} request failed${statusMessage}`, 502);
}
async function getAccessToken(mpesa) {
    if (cachedAccessToken && cachedAccessToken.expiresAt > Date.now()) {
        return cachedAccessToken.value;
    }
    if (tokenRequest) {
        return tokenRequest;
    }
    tokenRequest = (async () => {
        const url = `${getBaseUrl(mpesa)}/oauth/v1/generate`;
        let response;
        try {
            response = await axios_1.default.get(url, {
                params: { grant_type: "client_credentials" },
                auth: {
                    username: mpesa.consumerKey,
                    password: mpesa.consumerSecret,
                },
                timeout: REQUEST_TIMEOUT_MS,
            });
        }
        catch (error) {
            throwProviderError("OAuth", error);
        }
        const body = parseResponse(response);
        const accessToken = requiredString(body.access_token, "access_token");
        const expiresInSeconds = Number(body.expires_in);
        if (!Number.isFinite(expiresInSeconds) || expiresInSeconds <= 0) {
            throw new AppError_1.AppError("Daraja OAuth response has an invalid expiry", 502);
        }
        cachedAccessToken = {
            value: accessToken,
            expiresAt: Date.now() + Math.max(0, expiresInSeconds - 30) * 1000,
        };
        return accessToken;
    })();
    try {
        return await tokenRequest;
    }
    finally {
        tokenRequest = undefined;
    }
}
async function postDaraja(mpesa, path, body, operation) {
    const accessToken = await getAccessToken(mpesa);
    try {
        const response = await axios_1.default.post(`${getBaseUrl(mpesa)}${path}`, body, {
            headers: { Authorization: `Bearer ${accessToken}` },
            timeout: REQUEST_TIMEOUT_MS,
        });
        return parseResponse(response);
    }
    catch (error) {
        throwProviderError(operation, error);
    }
}
async function initiateStkPush(input) {
    const amount = roundMpesaAmount(input.amount);
    const phoneNumber = normalizeMpesaPhoneNumber(input.phoneNumber);
    if (config_1.config.paymentMode === "mock") {
        return {
            checkoutRequestId: `MOCK-${(0, crypto_1.randomUUID)()}`,
            merchantRequestId: `MOCK-${(0, crypto_1.randomUUID)()}`,
            responseCode: "0",
            responseDescription: "Mock STK push accepted",
            customerMessage: "Mock STK push accepted",
            amount,
        };
    }
    const mpesa = getMpesaConfig();
    const timestamp = formatDarajaTimestamp();
    const password = Buffer.from(`${mpesa.shortcode}${mpesa.passkey}${timestamp}`).toString("base64");
    const response = await postDaraja(mpesa, "/mpesa/stkpush/v1/processrequest", {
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
    }, "STK Push");
    const code = responseCode(response.ResponseCode);
    if (code !== "0") {
        throw new AppError_1.AppError("Daraja did not accept the STK Push request", 502);
    }
    return {
        checkoutRequestId: requiredString(response.CheckoutRequestID, "CheckoutRequestID"),
        merchantRequestId: requiredString(response.MerchantRequestID, "MerchantRequestID"),
        responseCode: code,
        responseDescription: requiredString(response.ResponseDescription, "ResponseDescription"),
        customerMessage: typeof response.CustomerMessage === "string" ? response.CustomerMessage : undefined,
        amount,
    };
}
async function initiateB2CPayout(input) {
    const amount = roundMpesaAmount(input.amount);
    const phoneNumber = normalizeMpesaPhoneNumber(input.phoneNumber);
    if (config_1.config.paymentMode === "mock") {
        return {
            conversationId: `MOCK-${(0, crypto_1.randomUUID)()}`,
            originatorConversationId: `MOCK-${(0, crypto_1.randomUUID)()}`,
            responseCode: "0",
            responseDescription: "Mock B2C payout accepted",
            amount,
        };
    }
    const mpesa = getMpesaConfig();
    const response = await postDaraja(mpesa, "/mpesa/b2c/v3/paymentrequest", {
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
    }, "B2C");
    const code = responseCode(response.ResponseCode);
    if (code !== "0") {
        throw new AppError_1.AppError("Daraja did not accept the B2C payout request", 502);
    }
    return {
        conversationId: requiredString(response.ConversationID, "ConversationID"),
        originatorConversationId: requiredString(response.OriginatorConversationID, "OriginatorConversationID"),
        responseCode: code,
        responseDescription: requiredString(response.ResponseDescription, "ResponseDescription"),
        amount,
    };
}
async function queryStkPushStatus(checkoutRequestId) {
    const normalizedCheckoutRequestId = checkoutRequestId.trim();
    if (!normalizedCheckoutRequestId) {
        throw new AppError_1.AppError("CheckoutRequestID is required for an M-Pesa status query", 400);
    }
    if (config_1.config.paymentMode === "mock") {
        return {
            checkoutRequestId: normalizedCheckoutRequestId,
            resultCode: 0,
            resultDescription: "Mock payment confirmed",
        };
    }
    const mpesa = getMpesaConfig();
    const timestamp = formatDarajaTimestamp();
    const password = Buffer.from(`${mpesa.shortcode}${mpesa.passkey}${timestamp}`).toString("base64");
    const response = await postDaraja(mpesa, "/mpesa/stkpushquery/v1/query", {
        BusinessShortCode: mpesa.shortcode,
        Password: password,
        Timestamp: timestamp,
        CheckoutRequestID: normalizedCheckoutRequestId,
    }, "STK status query");
    const resultCodeValue = response.ResultCode;
    const resultCode = resultCodeValue === undefined || resultCodeValue === null || resultCodeValue === ""
        ? null
        : Number(resultCodeValue);
    if (resultCode !== null && !Number.isInteger(resultCode)) {
        throw new AppError_1.AppError("Daraja status query returned an invalid ResultCode", 502);
    }
    return {
        checkoutRequestId: requiredString(response.CheckoutRequestID, "CheckoutRequestID"),
        merchantRequestId: typeof response.MerchantRequestID === "string" ? response.MerchantRequestID : undefined,
        resultCode,
        resultDescription: typeof response.ResultDesc === "string" ? response.ResultDesc : undefined,
    };
}
