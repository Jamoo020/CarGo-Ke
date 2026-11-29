import { UserRole } from "@prisma/client";
import { config } from "../config";
import { confirmTripPayment, simulateMockMpesaSuccess } from "./paymentService";

jest.mock("../db", () => ({ prisma: {} }));
jest.mock("../config", () => ({
  config: {
    environment: "production",
    paymentMode: "live",
    allowMockPaymentsInProduction: false,
    paymentProviderCurrency: "KES",
  },
}));

describe("production payment confirmation", () => {
  it.each([
    ["customers", UserRole.CUSTOMER],
    ["administrators", UserRole.ADMIN],
  ])("does not allow manual confirmation by %s", async (_label, role) => {
    await expect(
      confirmTripPayment("payment-1", { providerReference: "attempt-ref-1" }, { userId: "user-1", role }),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: "Manual payment confirmation is disabled in production unless mock payments are explicitly enabled",
    });
  });

  it("blocks mock simulation in production unless the staging override is enabled", async () => {
    config.paymentMode = "mock";
    config.allowMockPaymentsInProduction = false;

    await expect(
      simulateMockMpesaSuccess("payment-1", {
        userId: "customer-1",
        role: UserRole.CUSTOMER,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      message: "Mock M-Pesa simulation is disabled in production unless explicitly enabled",
    });
  });
});
