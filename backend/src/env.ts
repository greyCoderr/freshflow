import { z } from "zod";
const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  COOKIE_SECURE: z.enum(["true", "false"]).default("false").transform((v) => v === "true"),
  SESSION_HOURS: z.coerce.number().default(12),
  CLIENT_ORIGIN: z.string().default("http://localhost:5173"),
  /** Temporary password for admin-created accounts. The user must change it at first sign-in. */
  DEFAULT_PASSWORD: z.string().min(8).default("FreshFlow2026!"),
  /** Login/register attempts allowed per IP per 15 minutes. */
  AUTH_RATE_LIMIT: z.coerce.number().int().positive().default(30),
  /** Checkout attempts allowed per signed-in user per 15 minutes (fair use; the global /api limiter still applies). */
  CHECKOUT_RATE_LIMIT: z.coerce.number().int().positive().default(10),
  /** "off" turns off the background job that rejects New orders older than new_order_expiry_hours (tests, one-off scripts). */
  ORDER_EXPIRY_JOB: z.enum(["on", "off"]).default("on"),
});
// A missing NODE_ENV is treated as production: never fall back to dev secrets silently.
/** Values shipped in .env.example and the docs. Never acceptable in production. */
const SAMPLE_VALUES = new Set(["FreshFlow2026!", "Admin2026!", "Demo-Pass-2026"]);
export type Env = z.infer<typeof schema>;
export function loadEnv(src: NodeJS.ProcessEnv = process.env): Env {
  const parsed = schema.safeParse({ ...src, NODE_ENV: src.NODE_ENV || "production" });
  if (!parsed.success) throw new Error("Invalid environment: " + parsed.error.issues.map((i) => i.path.join(".")).join(", "));
  if (parsed.data.NODE_ENV === "production") {
    // 0014: production refuses the sample values from .env.example, so a copied file cannot go live as is.
    const problems: string[] = [];
    if (!parsed.data.COOKIE_SECURE) problems.push("COOKIE_SECURE must be true in production");
    if (!src.DEFAULT_PASSWORD) problems.push("DEFAULT_PASSWORD must be set in production");
    else if (SAMPLE_VALUES.has(src.DEFAULT_PASSWORD) || src.DEFAULT_PASSWORD.length < 10) problems.push("DEFAULT_PASSWORD must be your own value, at least 10 characters (not the sample)");
    if (/change-?me|dev-only|example|secret-here/i.test(parsed.data.JWT_SECRET) || new Set(parsed.data.JWT_SECRET).size < 12) problems.push("JWT_SECRET must be a long random value (not the sample)");
    if (problems.length) throw new Error(problems.join("; "));
  }
  return parsed.data;
}
