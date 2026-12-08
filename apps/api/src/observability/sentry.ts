import * as Sentry from "@sentry/nestjs";
import { scrubTelemetryBreadcrumb, scrubTelemetryEvent } from "sync-core";
import { type AppEnv, getEnv } from "../config/env";

export type ApiSentryOptions = NonNullable<Parameters<typeof Sentry.init>[0]>;

let apiSentryInitialized = false;

export function buildApiSentryOptions(dsn: string, environment: string): ApiSentryOptions {
  const beforeSend: NonNullable<ApiSentryOptions["beforeSend"]> = (event) =>
    scrubTelemetryEvent(event);
  const beforeBreadcrumb: NonNullable<ApiSentryOptions["beforeBreadcrumb"]> = (breadcrumb) =>
    scrubTelemetryBreadcrumb(breadcrumb);

  return {
    dsn,
    enabled: Boolean(dsn),
    environment,
    // Sentry v11: tắt toàn bộ thu thập PII mặc định qua dataCollection trước khi lọc trong beforeSend.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: {
        document: false,
        variables: false,
      },
    },
    tracesSampleRate: 0,
    beforeSend,
    beforeBreadcrumb,
  };
}

export function initApiSentry(env: AppEnv = getEnv()): boolean {
  if (!env.SENTRY_DSN) {
    return false;
  }
  Sentry.init(buildApiSentryOptions(env.SENTRY_DSN, env.NODE_ENV));
  apiSentryInitialized = true;
  return true;
}

export function isApiSentryInitialized(): boolean {
  return apiSentryInitialized;
}
