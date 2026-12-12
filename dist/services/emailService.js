"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendWelcomeEmail = sendWelcomeEmail;
exports.sendNewQuoteEmail = sendNewQuoteEmail;
exports.sendKycApprovedEmail = sendKycApprovedEmail;
exports.sendTripStatusEmail = sendTripStatusEmail;
const resend_1 = require("resend");
const config_1 = require("../config");
const HTML_ESCAPES = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};
function escapeHtml(value) {
    return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}
async function sendEmail(to, subject, html) {
    const apiKey = config_1.config.resendApiKey?.trim();
    if (!apiKey) {
        console.warn("[Email] RESEND_API_KEY is unset; skipping notification.");
        return;
    }
    const from = config_1.config.resendFromEmail?.trim();
    if (!from) {
        console.warn("[Email] RESEND_FROM_EMAIL is unset; skipping notification.");
        return;
    }
    try {
        const { error } = await new resend_1.Resend(apiKey).emails.send({ from, to, subject, html });
        if (error) {
            console.error("[Email] Resend rejected notification:", error.message);
        }
    }
    catch (error) {
        console.error("[Email] Notification send failed:", error instanceof Error ? error.message : "unknown error");
    }
}
function sendWelcomeEmail(to, name) {
    return sendEmail(to, "Welcome to CarGo Kenya", `<h1>Welcome, ${escapeHtml(name)}</h1><p>Your CarGo Kenya account is ready.</p>`);
}
function sendNewQuoteEmail(to, requestId) {
    return sendEmail(to, "A driver submitted a quote", `<p>A driver submitted a quote for request ${escapeHtml(requestId)}. Sign in to review it.</p>`);
}
function sendKycApprovedEmail(to, name) {
    return sendEmail(to, "Your driver account is approved", `<h1>Congratulations, ${escapeHtml(name)}</h1><p>Your driver account has been approved.</p>`);
}
function sendTripStatusEmail(to, tripId, status) {
    return sendEmail(to, `Trip update: ${status}`, `<p>Trip ${escapeHtml(tripId)} is now ${escapeHtml(status)}.</p>`);
}
