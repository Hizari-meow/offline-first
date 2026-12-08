/**
 * Bảo đảm mọi bản build production luôn dùng HTTPS (không cho phép cleartext HTTP),
 * trừ khi chạy smoke test cục bộ trên Emulator có gắn cờ EXPO_E2E_CLEARTEXT=1.
 */
export function resolveApiBaseUrl(
  env: Record<string, string | undefined> = process.env,
  isDev = typeof __DEV__ !== "undefined" ? __DEV__ : true,
): string {
  const raw = env.EXPO_PUBLIC_API_URL?.trim();
  const requireHttps =
    (env.EXPO_PUBLIC_APP_ENV === "production" || !isDev) && env.EXPO_E2E_CLEARTEXT !== "1";

  if (requireHttps) {
    if (!raw) {
      throw new Error("EXPO_PUBLIC_API_URL is required in production builds");
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("EXPO_PUBLIC_API_URL must be a valid https:// URL in production builds");
    }
    if (parsed.protocol !== "https:") {
      throw new Error("EXPO_PUBLIC_API_URL must use https:// in production builds");
    }
    return raw.replace(/\/+$/, "");
  }

  return (raw && raw.length > 0 ? raw : "http://localhost:3000").replace(/\/+$/, "");
}
