import { Resend } from "resend";
import { config } from "../config";
import { sendWelcomeEmail } from "./emailService";

jest.mock("resend", () => ({
  Resend: jest.fn().mockImplementation(() => ({
    emails: {
      send: jest.fn().mockResolvedValue({ data: { id: "email-1" }, error: null }),
    },
  })),
}));

const originalApiKey = config.resendApiKey;
const originalFromEmail = config.resendFromEmail;
const mockedResend = jest.mocked(Resend);

describe("email notifications", () => {
  afterEach(() => {
    config.resendApiKey = originalApiKey;
    config.resendFromEmail = originalFromEmail;
    jest.clearAllMocks();
  });

  it("warns and skips delivery when the Resend API key is missing", async () => {
    const warning = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    config.resendApiKey = undefined;

    await expect(sendWelcomeEmail("customer@example.test", "Customer")).resolves.toBeUndefined();

    expect(warning).toHaveBeenCalledWith(
      "[Email] RESEND_API_KEY is unset; skipping notification.",
    );
    expect(mockedResend).not.toHaveBeenCalled();
    warning.mockRestore();
  });

  it("escapes user-provided HTML and sends with the configured sender", async () => {
    config.resendApiKey = "test-api-key";
    config.resendFromEmail = "CarGo Kenya <noreply@example.test>";

    await sendWelcomeEmail("customer@example.test", '<Alex & "Co">');

    const client = mockedResend.mock.results[0]?.value;
    expect(client?.emails.send).toHaveBeenCalledWith({
      from: "CarGo Kenya <noreply@example.test>",
      to: "customer@example.test",
      subject: "Welcome to CarGo Kenya",
      html: expect.stringContaining("Welcome, &lt;Alex &amp; &quot;Co&quot;&gt;"),
    });
  });
});
