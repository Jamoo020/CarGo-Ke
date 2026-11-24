jest.mock("../config", () => ({
  config: { paymentMode: "mock", mpesa: null },
}));

import { initiateStkPush, normalizeMpesaPhoneNumber, roundMpesaAmount } from "./darajaClient";

describe("Daraja client mock mode", () => {
  it("returns a fake STK request with the whole-shilling amount", async () => {
    const result = await initiateStkPush({
      amount: 125.5,
      phoneNumber: "0712345678",
      accountReference: "TRIP123",
      transactionDescription: "Trip payment",
    });

    expect(result.amount).toBe(126);
    expect(result.checkoutRequestId).toMatch(/^MOCK-/);
    expect(result.merchantRequestId).toMatch(/^MOCK-/);
    expect(result.responseCode).toBe("0");
  });

  it("rounds positive amounts and rejects values that cannot produce a shilling", () => {
    expect(roundMpesaAmount(125.49)).toBe(125);
    expect(() => roundMpesaAmount(0.4)).toThrow("must round to at least one shilling");
  });

  it("normalizes local Kenyan mobile numbers and rejects invalid ones", () => {
    expect(normalizeMpesaPhoneNumber("0712345678")).toBe("254712345678");
    expect(() => normalizeMpesaPhoneNumber("12345")).toThrow(
      "Enter a valid Kenyan M-Pesa phone number",
    );
  });
});
