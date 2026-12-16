import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.js";
const base = { DATABASE_URL: "mysql://x", JWT_SECRET: "x".repeat(32) };
describe("loadEnv", () => {
  it("treats a missing NODE_ENV as production and refuses insecure cookies", () => {
    expect(() => loadEnv({ ...base })).toThrow(/COOKIE_SECURE/);
  });
  it("accepts development", () => { expect(loadEnv({ ...base, NODE_ENV: "development" }).NODE_ENV).toBe("development"); });
  it("rejects short secrets", () => { expect(() => loadEnv({ ...base, JWT_SECRET: "short", NODE_ENV: "development" })).toThrow(); });
  const prod = { ...base, NODE_ENV: "production", COOKIE_SECURE: "true", JWT_SECRET: "k8Q2vN7xR4mP9tL1wZ6cB3yH5dF0gJ2s", DEFAULT_PASSWORD: "Bfdc-Temp-7Xq" };
  it("accepts a proper production setup", () => { expect(loadEnv(prod).COOKIE_SECURE).toBe(true); });
  it("refuses the sample values in production", () => {
    expect(() => loadEnv({ ...prod, JWT_SECRET: "dev-only-change-me-dev-only-change-me-0123" })).toThrow(/JWT_SECRET/);
    expect(() => loadEnv({ ...prod, JWT_SECRET: "a".repeat(40) })).toThrow(/JWT_SECRET/);
    expect(() => loadEnv({ ...prod, DEFAULT_PASSWORD: "FreshFlow2026!" })).toThrow(/DEFAULT_PASSWORD/);
    expect(() => loadEnv({ ...prod, DEFAULT_PASSWORD: undefined })).toThrow(/DEFAULT_PASSWORD/);
    expect(() => loadEnv({ ...prod, COOKIE_SECURE: "false" })).toThrow(/COOKIE_SECURE/);
  });
  it("never puts a secret value in the error message", () => {
    try { loadEnv({ ...prod, JWT_SECRET: "dev-only-change-me-dev-only-change-me-0123", DEFAULT_PASSWORD: "FreshFlow2026!" }); } catch (e) {
      expect(String(e)).not.toContain("dev-only-change-me"); expect(String(e)).not.toContain("FreshFlow2026!");
    }
  });
});
