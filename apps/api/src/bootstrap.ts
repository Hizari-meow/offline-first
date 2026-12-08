import type { INestApplication } from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import { type AppEnv, getEnv } from "./config/env";
import { SentryExceptionFilter } from "./observability/sentry-exception.filter";

/**
 * Áp dụng cấu hình Express/HTTP dùng chung cho cả production (main.ts) và test E2E.
 */
export function configureNestApp(app: INestApplication, env: AppEnv = getEnv()): void {
  const adapter = app.getHttpAdapter().getInstance() as {
    set?: (key: string, value: unknown) => void;
  };
  // Cấu hình đúng số proxy hop của nền tảng (Render: 1, Cloudflare -> Render: 2)
  // để Express tách IP thật từ phải sang trái và chống client giả mạo header X-Forwarded-For.
  adapter.set?.("trust proxy", env.TRUST_PROXY_HOPS > 0 ? env.TRUST_PROXY_HOPS : false);
  const { httpAdapter } = app.get(HttpAdapterHost);
  app.useGlobalFilters(new SentryExceptionFilter(httpAdapter));
}
