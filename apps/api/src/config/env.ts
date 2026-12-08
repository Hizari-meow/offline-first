import { z } from "zod";

const INSECURE_SECRET_MARKERS = ["dev_jwt_access_secret", "change_me", "secret_min_32"];

const optionalNonEmptyString = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));

const envSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.string().min(1),
    DIRECT_DATABASE_URL: optionalNonEmptyString,
    // ADR-0015: Tùy chọn cho phép bỏ Redis ngoài khi chạy đúng 1 instance.
    REDIS_URL: optionalNonEmptyString,
    JWT_ACCESS_SECRET: z.string().min(16),
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
    TRUST_PROXY: z.enum(["true", "false"]).optional(),
    TRUST_PROXY_HOPS: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.coerce.number().int().min(0).max(10).optional(),
    ),
    SENTRY_DSN: optionalNonEmptyString,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === "production") {
      if (env.JWT_ACCESS_SECRET.length < 32) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_ACCESS_SECRET"],
          message: "JWT_ACCESS_SECRET must be at least 32 characters in production",
        });
      }
      if (INSECURE_SECRET_MARKERS.some((marker) => env.JWT_ACCESS_SECRET.includes(marker))) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_ACCESS_SECRET"],
          message: "JWT_ACCESS_SECRET must not use a default placeholder in production",
        });
      }
    }
  })
  .transform((env) => ({
    ...env,
    TRUST_PROXY_HOPS: env.TRUST_PROXY_HOPS ?? (env.TRUST_PROXY === "true" ? 1 : 0),
  }));

export type AppEnv = z.infer<typeof envSchema>;

export function getEnv(rawEnv: Record<string, string | undefined> = process.env): AppEnv {
  return envSchema.parse(rawEnv);
}
