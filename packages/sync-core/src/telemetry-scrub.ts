const REDACTED = "[REDACTED]";
const MAX_DEPTH = 12;

const SENSITIVE_KEYS = new Set([
  "password",
  "passwordhash",
  "newpassword",
  "currentpassword",
  "authorization",
  "cookie",
  "cookies",
  "setcookie",
  "token",
  "accesstoken",
  "refreshtoken",
  "tokenhash",
  "jwt",
  "secret",
  "apikey",
  "xapikey",
  "clientsecret",
  "email",
  "ipaddress",
  "remoteaddress",
  "xforwardedfor",
  "xrealip",
  "cfconnectingip",
  "trueclientip",
  "note",
  "amount",
  "amountminor",
  "limitminor",
  "openingbalanceminor",
  "balance",
  "balanceminor",
  "spentminor",
  "incomeminor",
  "expenseminor",
  "walletname",
  "towalletname",
  "categoryname",
  "payload",
  "ops",
  "changes",
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function isSensitiveTelemetryKey(key: string): boolean {
  return SENSITIVE_KEYS.has(normalizeKey(key));
}

export function scrubTelemetryString(input: string): string {
  return input
    .replace(/\b(postgres(?:ql)?|rediss?):\/\/[^\s:@/]+:[^\s@/]+@/gi, "$1://[REDACTED]:[REDACTED]@")
    .replace(/\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\b/g, "[REDACTED_JWT]")
    .replace(/\bAGE-SECRET-KEY-1[0-9A-Z]{20,}\b/g, "[REDACTED_AGE_KEY]")
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED_EMAIL]");
}

function scrubValue(value: unknown, ancestors: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return scrubTelemetryString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (depth >= MAX_DEPTH) return "[Truncated]";

  if (typeof value !== "object") {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (ancestors.has(value)) {
    return "[Circular]";
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => scrubValue(item, ancestors, depth + 1));
    }

    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveTelemetryKey(k)) {
        out[k] = REDACTED;
      } else {
        out[k] = scrubValue(v, ancestors, depth + 1);
      }
    }
    return out;
  } finally {
    ancestors.delete(value);
  }
}

function scrubRequestSection(
  requestObj: Record<string, unknown>,
  ancestors: WeakSet<object>,
): unknown {
  const out = scrubValue(requestObj, ancestors, 1) as Record<string, unknown>;
  const rawUrl = typeof requestObj.url === "string" ? requestObj.url : "";
  const isSensitiveRoute = /\/(auth|sync|me)\b/i.test(rawUrl);

  if (requestObj.cookies !== undefined) {
    out.cookies = REDACTED;
  }

  if (requestObj.query_string !== undefined) {
    if (typeof requestObj.query_string === "string") {
      out.query_string = scrubTelemetryString(requestObj.query_string).replace(
        /([^=&]+)=([^&]*)/g,
        (_m, k: string, v: string) =>
          isSensitiveTelemetryKey(k) ? `${k}=${REDACTED}` : `${k}=${v}`,
      );
    }
  }

  if (requestObj.data !== undefined) {
    if (typeof requestObj.data === "string") {
      try {
        const parsed: unknown = JSON.parse(requestObj.data);
        out.data = JSON.stringify(scrubValue(parsed, ancestors, 2));
      } catch {
        out.data = isSensitiveRoute ? "[REDACTED_BODY]" : scrubTelemetryString(requestObj.data);
      }
    } else if (requestObj.data && typeof requestObj.data === "object") {
      out.data = scrubValue(requestObj.data, ancestors, 2);
    }
  }

  return out;
}

/**
 * Lọc toàn bộ dữ liệu nhạy cảm (PII, token, mật khẩu, số tiền, ghi chú, tên ví/danh mục)
 * trước khi gửi event lên Sentry.
 */
export function scrubTelemetryEvent<T>(event: T): T {
  if (!event || typeof event !== "object") {
    return event;
  }
  const ancestors = new WeakSet<object>();
  const raw = event as Record<string, unknown>;
  const scrubbed = scrubValue(raw, ancestors, 0) as Record<string, unknown>;

  if (raw.user && typeof raw.user === "object") {
    const u = raw.user as Record<string, unknown>;
    scrubbed.user = typeof u.id === "string" ? { id: u.id } : undefined;
  }

  if (raw.request && typeof raw.request === "object") {
    scrubbed.request = scrubRequestSection(raw.request as Record<string, unknown>, ancestors);
  }

  return scrubbed as T;
}

export function scrubTelemetryBreadcrumb<T>(breadcrumb: T): T {
  return scrubTelemetryEvent(breadcrumb);
}
