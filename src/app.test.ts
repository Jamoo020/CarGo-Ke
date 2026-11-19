import request from "supertest";

describe("HTTP CORS allowlist", () => {
  const envKeys = ["NODE_ENV", "DATABASE_URL", "JWT_SECRET", "SOCKET_ALLOWED_ORIGINS"];
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  let app: import("express").Express;

  beforeAll(async () => {
    process.env.NODE_ENV = "test";
    process.env.DATABASE_URL = "postgresql://user:password@localhost:5432/cargo_kenya_test";
    process.env.JWT_SECRET = "test-jwt-secret";
    process.env.SOCKET_ALLOWED_ORIGINS = "https://cargo.example";
    jest.resetModules();
    app = (await import("./app")).default;
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it("allows a configured origin with credentials", async () => {
    const response = await request(app)
      .get("/health")
      .set("Origin", "https://cargo.example");

    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe("https://cargo.example");
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("does not return CORS headers for a disallowed origin", async () => {
    const response = await request(app)
      .get("/health")
      .set("Origin", "https://other.example");

    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("allows requests without an Origin header", async () => {
    const response = await request(app).get("/health");

    expect(response.status).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("responds to preflight OPTIONS with 204 and CORS headers", async () => {
    const response = await request(app)
      .options("/health")
      .set("Origin", "https://cargo.example")
      .set("Access-Control-Request-Method", "GET");

    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe("https://cargo.example");
    expect(response.headers["access-control-allow-methods"]).toContain("GET");
  });
});
