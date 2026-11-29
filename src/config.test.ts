import {
  getAllowMockPaymentsInProduction,
  getMpesaConfiguration,
  getMpesaLiveRefundsEnabled,
  getMpesaLiveWithdrawalsEnabled,
  getRuntimeEnvironment,
  isValidProductionPaymentWebhookSecret,
  validateProductionEnvironment,
} from "./config";

describe("production payment webhook secret validation", () => {
  it("requires at least 32 non-whitespace characters", () => {
    expect(isValidProductionPaymentWebhookSecret("a".repeat(32))).toBe(true);
    expect(isValidProductionPaymentWebhookSecret("a".repeat(31))).toBe(false);
    expect(isValidProductionPaymentWebhookSecret(" ".repeat(32))).toBe(false);
  });
});

describe("explicit runtime environment", () => {
  it("accepts only explicitly named supported environments", () => {
    expect(getRuntimeEnvironment("development")).toBe("development");
    expect(getRuntimeEnvironment("test")).toBe("test");
    expect(getRuntimeEnvironment("production")).toBe("production");
    const currentNodeEnv = process.env.NODE_ENV;
    delete process.env.NODE_ENV;
    try {
      expect(() => getRuntimeEnvironment()).toThrow(
        "NODE_ENV must be explicitly set to development, test, or production",
      );
    } finally {
      if (currentNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = currentNodeEnv;
      }
    }
    expect(() => getRuntimeEnvironment("prod")).toThrow(
      "NODE_ENV must be explicitly set to development, test, or production",
    );
  });
});

describe("production configuration validation", () => {
  const validProductionEnvironment: NodeJS.ProcessEnv = {
    NODE_ENV: "production",
    JWT_SECRET: "j".repeat(32),
    PAYMENT_MODE: "live",
    PAYMENT_PROVIDER_CURRENCY: "KES",
    PAYMENT_WEBHOOK_SECRET: "w".repeat(32),
    SOCKET_ALLOWED_ORIGINS: "https://cargo.example",
    MPESA_ENVIRONMENT: "production",
    MPESA_CONSUMER_KEY: "consumer-key",
    MPESA_CONSUMER_SECRET: "consumer-secret",
    MPESA_PASSKEY: "passkey",
    MPESA_SHORTCODE: "123456",
    MPESA_CALLBACK_URL: "https://cargo.example/api/payments/mpesa-callback",
    MPESA_INITIATOR_NAME: "initiator",
    MPESA_SECURITY_CREDENTIAL: "credential",
    MPESA_B2C_RESULT_URL: "https://cargo.example/api/payments/mpesa-b2c-result",
    MPESA_B2C_TIMEOUT_URL: "https://cargo.example/api/payments/mpesa-b2c-timeout",
  };

  it("requires a strong JWT secret and webhook secret", () => {
    expect(() =>
      validateProductionEnvironment("production", {
        ...validProductionEnvironment,
        JWT_SECRET: undefined,
      }),
    ).toThrow("JWT_SECRET must be configured");

    expect(() =>
      validateProductionEnvironment("production", {
        ...validProductionEnvironment,
        PAYMENT_WEBHOOK_SECRET: undefined,
      }),
    ).toThrow("PAYMENT_WEBHOOK_SECRET must be configured");
  });

  describe("M-Pesa configuration", () => {
    it("does not require Daraja credentials in mock mode", () => {
      expect(getMpesaConfiguration("mock", "development", {})).toBeNull();
    });

    it("requires Daraja credentials in live mode", () => {
      expect(() => getMpesaConfiguration("live", "development", {})).toThrow(
        "Missing required environment variable: MPESA_ENVIRONMENT",
      );
    });
  });

  it("requires explicit live payment mode, currency, and HTTPS socket origins", () => {
    expect(() =>
      validateProductionEnvironment("production", {
        ...validProductionEnvironment,
        PAYMENT_MODE: undefined,
      }),
    ).toThrow("PAYMENT_MODE must be explicitly set to live");

    expect(() =>
      validateProductionEnvironment("production", {
        ...validProductionEnvironment,
        PAYMENT_MODE: "mock",
      }),
    ).toThrow("PAYMENT_MODE must be explicitly set to live");

    expect(() =>
      validateProductionEnvironment("production", {
        ...validProductionEnvironment,
        PAYMENT_PROVIDER_CURRENCY: undefined,
      }),
    ).toThrow("PAYMENT_PROVIDER_CURRENCY must be explicitly set");

    expect(() =>
      validateProductionEnvironment("production", {
        ...validProductionEnvironment,
        SOCKET_ALLOWED_ORIGINS: "http://cargo.example",
      }),
    ).toThrow("SOCKET_ALLOWED_ORIGINS must contain valid HTTPS origins");
  });

  it("allows production mock payments only with an explicit staging override", () => {
    const mockProductionEnvironment: NodeJS.ProcessEnv = {
      ...validProductionEnvironment,
      PAYMENT_MODE: "mock",
      ALLOW_PRODUCTION_MOCK_PAYMENTS: "true",
      MPESA_ENVIRONMENT: undefined,
    };

    expect(() =>
      validateProductionEnvironment("production", {
        ...mockProductionEnvironment,
        ALLOW_PRODUCTION_MOCK_PAYMENTS: "false",
      }),
    ).toThrow("PAYMENT_MODE must be explicitly set to live");

    expect(() =>
      validateProductionEnvironment("production", mockProductionEnvironment),
    ).not.toThrow();
    expect(getMpesaConfiguration("mock", "production", mockProductionEnvironment)).toBeNull();
  });

  it("supports the previous production mock override name", () => {
    expect(
      getAllowMockPaymentsInProduction({ ALLOW_MOCK_PAYMENTS_IN_PRODUCTION: "true" }),
    ).toBe(true);
  });

  it("does not apply production restrictions to explicit development and test environments", () => {
    expect(() => validateProductionEnvironment("development", {})).not.toThrow();
    expect(() => validateProductionEnvironment("test", {})).not.toThrow();
  });

  it("accepts a complete production security configuration", () => {
    expect(() =>
      validateProductionEnvironment("production", validProductionEnvironment),
    ).not.toThrow();
  });

  it("keeps live M-Pesa refunds disabled by default and validates explicit values", () => {
    expect(getMpesaLiveRefundsEnabled({})).toBe(false);
    expect(getMpesaLiveRefundsEnabled({ MPESA_LIVE_REFUNDS_ENABLED: "true" })).toBe(true);
    expect(getMpesaLiveRefundsEnabled({ MPESA_LIVE_REFUNDS_ENABLED: "false" })).toBe(false);
    expect(() => getMpesaLiveRefundsEnabled({ MPESA_LIVE_REFUNDS_ENABLED: "yes" })).toThrow(
      "MPESA_LIVE_REFUNDS_ENABLED must be either true or false",
    );
  });

  it("keeps live M-Pesa withdrawals disabled by default and validates explicit values", () => {
    expect(getMpesaLiveWithdrawalsEnabled({})).toBe(false);
    expect(getMpesaLiveWithdrawalsEnabled({ MPESA_LIVE_WITHDRAWALS_ENABLED: "true" })).toBe(true);
    expect(getMpesaLiveWithdrawalsEnabled({ MPESA_LIVE_WITHDRAWALS_ENABLED: "false" })).toBe(false);
    expect(() => getMpesaLiveWithdrawalsEnabled({ MPESA_LIVE_WITHDRAWALS_ENABLED: "yes" })).toThrow(
      "MPESA_LIVE_WITHDRAWALS_ENABLED must be either true or false",
    );
  });

  it("defaults the production mock override off and accepts only true or false", () => {
    expect(getAllowMockPaymentsInProduction({})).toBe(false);
    expect(getAllowMockPaymentsInProduction({ ALLOW_PRODUCTION_MOCK_PAYMENTS: "true" })).toBe(true);
    expect(getAllowMockPaymentsInProduction({ ALLOW_PRODUCTION_MOCK_PAYMENTS: "FALSE" })).toBe(false);
    expect(() =>
      getAllowMockPaymentsInProduction({ ALLOW_PRODUCTION_MOCK_PAYMENTS: "yes" }),
    ).toThrow("ALLOW_PRODUCTION_MOCK_PAYMENTS must be either true or false");
  });
});
