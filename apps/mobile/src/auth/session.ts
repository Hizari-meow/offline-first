import { z } from "zod";
import type { SecureStoreAdapter } from "../db/types";

const KEY_ACCESS_TOKEN = "expense_tracker_access_token";
const KEY_REFRESH_TOKEN = "expense_tracker_refresh_token";
const KEY_USER_ID = "expense_tracker_user_id";
const KEY_USER_EMAIL = "expense_tracker_user_email";

const authResponseSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string(),
    timezone: z.string().optional(),
  }),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
});

const refreshResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
});

export interface SessionUser {
  id: string;
  email: string;
}

export interface AuthSession {
  restore(): Promise<SessionUser | null>;
  getUser(): Promise<SessionUser | null>;
  getAccessToken(): Promise<string | null>;
  register(email: string, password: string): Promise<SessionUser>;
  login(email: string, password: string): Promise<SessionUser>;
  refreshSingleFlight(failedAccessToken?: string | null): Promise<string>;
  clearTokens(): Promise<void>;
  logout(): Promise<void>;
  deleteAccount(password: string): Promise<void>;
}

export class SessionExpiredError extends Error {
  constructor(message = "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.") {
    super(message);
  }
}

export class TransientAuthError extends Error {}

export function createAuthSession(deps: {
  baseUrl: string;
  secureStore: SecureStoreAdapter;
  fetchImpl?: typeof fetch;
  onSessionExpired?: () => void;
}): AuthSession {
  const fetchFn = deps.fetchImpl ?? fetch;
  let cachedAccessToken: string | null = null;
  let cachedUser: SessionUser | null = null;
  let inFlightRefresh: Promise<string> | null = null;

  async function saveTokens(accessToken: string, refreshToken: string): Promise<void> {
    // ADR-0012 (Accepted): Ghi bền RT2 xuống SecureStore TRƯỚC AT2 & RAM cache,
    // để nếu OS kill giữa chừng không bị giữ AT2 mà mất RT2.
    await deps.secureStore.setItemAsync(KEY_REFRESH_TOKEN, refreshToken);
    await deps.secureStore.setItemAsync(KEY_ACCESS_TOKEN, accessToken);
    cachedAccessToken = accessToken;
  }

  async function saveUser(user: SessionUser): Promise<void> {
    cachedUser = user;
    await Promise.all([
      deps.secureStore.setItemAsync(KEY_USER_ID, user.id),
      deps.secureStore.setItemAsync(KEY_USER_EMAIL, user.email),
    ]);
  }

  async function clearTokens(): Promise<void> {
    cachedAccessToken = null;
    cachedUser = null;
    await Promise.all([
      deps.secureStore.deleteItemAsync(KEY_ACCESS_TOKEN),
      deps.secureStore.deleteItemAsync(KEY_REFRESH_TOKEN),
      deps.secureStore.deleteItemAsync(KEY_USER_ID),
      deps.secureStore.deleteItemAsync(KEY_USER_EMAIL),
    ]);
  }

  async function authenticate(
    endpoint: "/auth/register" | "/auth/login",
    email: string,
    password: string,
  ): Promise<SessionUser> {
    const res = await fetchFn(`${deps.baseUrl}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: email.trim(), password }),
    });
    if (!res.ok) {
      let msg = `Đăng nhập thất bại (HTTP ${res.status})`;
      try {
        const body = (await res.json()) as { message?: string };
        if (body.message) msg = body.message;
      } catch {
        // Ignore JSON parse failure
      }
      throw new Error(msg);
    }

    const parsed = authResponseSchema.parse(await res.json());
    const user: SessionUser = { id: parsed.user.id, email: parsed.user.email };
    await saveTokens(parsed.accessToken, parsed.refreshToken);
    await saveUser(user);
    return user;
  }

  async function performRefresh(): Promise<string> {
    const rt = await deps.secureStore.getItemAsync(KEY_REFRESH_TOKEN);
    if (!rt) {
      await clearTokens();
      deps.onSessionExpired?.();
      throw new SessionExpiredError();
    }

    const res = await fetchFn(`${deps.baseUrl}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: rt }),
    });
    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) {
        throw new TransientAuthError(`http_${res.status}`);
      }
      await clearTokens();
      deps.onSessionExpired?.();
      throw new SessionExpiredError();
    }

    const parsed = refreshResponseSchema.parse(await res.json());
    await saveTokens(parsed.accessToken, parsed.refreshToken);
    return parsed.accessToken;
  }

  return {
    async restore(): Promise<SessionUser | null> {
      const [at, uid, email] = await Promise.all([
        deps.secureStore.getItemAsync(KEY_ACCESS_TOKEN),
        deps.secureStore.getItemAsync(KEY_USER_ID),
        deps.secureStore.getItemAsync(KEY_USER_EMAIL),
      ]);
      cachedAccessToken = at;
      if (uid && email) {
        cachedUser = { id: uid, email };
        return cachedUser;
      }
      cachedUser = null;
      return null;
    },

    async getUser(): Promise<SessionUser | null> {
      if (cachedUser) return cachedUser;
      return this.restore();
    },

    async getAccessToken(): Promise<string | null> {
      if (cachedAccessToken) return cachedAccessToken;
      cachedAccessToken = await deps.secureStore.getItemAsync(KEY_ACCESS_TOKEN);
      return cachedAccessToken;
    },

    register(email, password) {
      return authenticate("/auth/register", email, password);
    },

    login(email, password) {
      return authenticate("/auth/login", email, password);
    },

    async refreshSingleFlight(failedAccessToken?: string | null): Promise<string> {
      const current = await this.getAccessToken();
      if (failedAccessToken && current && current !== failedAccessToken) {
        return current;
      }

      if (!inFlightRefresh) {
        inFlightRefresh = performRefresh().finally(() => {
          inFlightRefresh = null;
        });
      }
      return inFlightRefresh;
    },

    clearTokens,

    async logout(): Promise<void> {
      const rt = await deps.secureStore.getItemAsync(KEY_REFRESH_TOKEN);
      if (rt) {
        try {
          await fetchFn(`${deps.baseUrl}/auth/logout`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refreshToken: rt }),
          });
        } catch {
          // Best-effort server revocation; always clear local tokens afterward
        }
      }
      await clearTokens();
    },

    async deleteAccount(password: string): Promise<void> {
      if (!password) {
        throw new Error("Vui lòng nhập mật khẩu hiện tại để xác nhận");
      }
      let token = await this.getAccessToken();
      if (!token) {
        token = await this.refreshSingleFlight(null);
      }

      const sendDelete = (bearer: string) =>
        fetchFn(`${deps.baseUrl}/me`, {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${bearer}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ password }),
        });

      let res = await sendDelete(token);
      if (res.status === 401) {
        const refreshed = await this.refreshSingleFlight(token);
        res = await sendDelete(refreshed);
      }
      if (!res.ok) {
        let message = `Không thể xóa tài khoản (HTTP ${res.status})`;
        try {
          const errBody = (await res.json()) as { message?: unknown };
          if (typeof errBody?.message === "string" && errBody.message.trim().length > 0) {
            message = errBody.message;
          }
        } catch {
          // Bỏ qua nếu body không phải JSON
        }
        throw new Error(message);
      }
      await clearTokens();
    },
  };
}
