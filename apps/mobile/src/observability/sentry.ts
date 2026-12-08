import * as Sentry from "@sentry/react-native";
import type { ReactNativeOptions } from "@sentry/react-native";
import { scrubTelemetryBreadcrumb, scrubTelemetryEvent } from "sync-core";

export function buildMobileSentryOptions(
  dsn: string,
  environment = "production",
): ReactNativeOptions {
  return {
    dsn,
    enabled: Boolean(dsn),
    environment,
    sendDefaultPii: false,
    // Bảo vệ quyền riêng tư tài chính: không chụp màn hình hay cây view chứa số dư/giao dịch.
    attachScreenshot: false,
    attachViewHierarchy: false,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend: (event) => scrubTelemetryEvent(event),
    beforeBreadcrumb: (breadcrumb) => scrubTelemetryBreadcrumb(breadcrumb),
  };
}

export function initMobileSentry(
  env: Record<string, string | undefined> = {
    EXPO_PUBLIC_SENTRY_DSN: process.env.EXPO_PUBLIC_SENTRY_DSN,
    EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
  },
): boolean {
  const dsn = env.EXPO_PUBLIC_SENTRY_DSN?.trim();
  if (!dsn) {
    return false;
  }
  const appEnv = env.EXPO_PUBLIC_APP_ENV?.trim() || "development";
  Sentry.init(buildMobileSentryOptions(dsn, appEnv));
  return true;
}
