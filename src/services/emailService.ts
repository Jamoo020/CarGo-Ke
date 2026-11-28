import { Resend } from "resend";
import { config } from "../config";

type TripEmailStatus = "IN_TRANSIT" | "DELIVERED";

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);
}

async function sendEmail(to: string, subject: string, html: string): Promise<void> {
  const apiKey = config.resendApiKey?.trim();
  if (!apiKey) {
    console.warn("[Email] RESEND_API_KEY is unset; skipping notification.");
    return;
  }

  const from = config.resendFromEmail?.trim();
  if (!from) {
    console.warn("[Email] RESEND_FROM_EMAIL is unset; skipping notification.");
    return;
  }

  try {
    const { error } = await new Resend(apiKey).emails.send({ from, to, subject, html });
    if (error) {
      console.error("[Email] Resend rejected notification:", error.message);
    }
  } catch (error) {
    console.error(
      "[Email] Notification send failed:",
      error instanceof Error ? error.message : "unknown error",
    );
  }
}

export function sendWelcomeEmail(to: string, name: string): Promise<void> {
  return sendEmail(
    to,
    "Welcome to CarGo Kenya",
    `<h1>Welcome, ${escapeHtml(name)}</h1><p>Your CarGo Kenya account is ready.</p>`,
  );
}

export function sendNewQuoteEmail(to: string, requestId: string): Promise<void> {
  return sendEmail(
    to,
    "A driver submitted a quote",
    `<p>A driver submitted a quote for request ${escapeHtml(requestId)}. Sign in to review it.</p>`,
  );
}

export function sendKycApprovedEmail(to: string, name: string): Promise<void> {
  return sendEmail(
    to,
    "Your driver account is approved",
    `<h1>Congratulations, ${escapeHtml(name)}</h1><p>Your driver account has been approved.</p>`,
  );
}

export function sendTripStatusEmail(
  to: string,
  tripId: string,
  status: TripEmailStatus,
): Promise<void> {
  return sendEmail(
    to,
    `Trip update: ${status}`,
    `<p>Trip ${escapeHtml(tripId)} is now ${escapeHtml(status)}.</p>`,
  );
}
