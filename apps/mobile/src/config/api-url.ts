function readDefaultApiEnv(): Record<string, string | undefined> {
  // babel-preset-expo chỉ thay thế biến môi trường ở compile-time khi tham chiếu tĩnh process.env.EXPO_PUBLIC_*
  return {
    EXPO_PUBLIC_API_URL: process.env.EXPO_PUBLIC_API_URL,
    EXPO_PUBLIC_APP_ENV: process.env.EXPO_PUBLIC_APP_ENV,
  };
}

/**
 * Bảo đảm mọi bản build production luôn dùng HTTPS (không cho phép cleartext HTTP).
 * Chỉ bản E2E Emulator cục bộ (không gắn EXPO_PUBLIC_APP_ENV=production) mới phép gọi loopback localhost qua adb reverse.
 */
export function resolveApiBaseUrl(
  env: Record<string, string | undefined> = readDefaultApiEnv(),
  isDev = typeof __DEV__ !== "undefined" ? __DEV__ : true,
): string {
  const raw = env.EXPO_PUBLIC_API_URL?.trim();
  const isProdProfile = env.EXPO_PUBLIC_APP_ENV === "production";

  if (isProdProfile || !isDev) {
    if (!raw) {
      throw new Error("EXPO_PUBLIC_API_URL is required in production builds");
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("EXPO_PUBLIC_API_URL must be a valid https:// URL in production builds");
    }
    const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && (isProdProfile || !isLoopback)) {
      throw new Error("EXPO_PUBLIC_API_URL must use https:// in production builds");
    }
    return raw.replace(/\/+$/, "");
  }

  return (raw && raw.length > 0 ? raw : "http://localhost:3000").replace(/\/+$/, "");
}
