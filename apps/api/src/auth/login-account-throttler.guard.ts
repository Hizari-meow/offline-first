import { createHash } from "node:crypto";
import { Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { ThrottlerException } from "@nestjs/throttler";
import { RedisThrottlerStorage } from "../redis/redis-throttler.storage";

interface LoginRequestShape {
  body?: { email?: unknown };
}

interface HeaderResponseShape {
  setHeader?(name: string, value: string): void;
}

/**
 * Giới hạn tốc độ đăng nhập theo tài khoản (email chuẩn hóa) song song với giới hạn theo IP,
 * chặn tấn công brute-force phân tán qua nhiều IP nhắm vào cùng một email.
 */
@Injectable()
export class LoginAccountThrottlerGuard implements CanActivate {
  private static readonly TTL_MS = 60_000;
  private static readonly LIMIT = 5;

  constructor(private readonly storage: RedisThrottlerStorage) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<LoginRequestShape>();
    const res = http.getResponse<HeaderResponseShape>();

    const rawEmail = req.body?.email;
    if (typeof rawEmail !== "string" || rawEmail.trim().length === 0) {
      return true;
    }

    const normalizedEmail = rawEmail.trim().toLowerCase();
    const accountHash = createHash("sha256").update(normalizedEmail).digest("hex");

    const record = await this.storage.increment(
      accountHash,
      LoginAccountThrottlerGuard.TTL_MS,
      LoginAccountThrottlerGuard.LIMIT,
      0,
      "login_account",
    );

    if (record.isBlocked) {
      res.setHeader?.("Retry-After", String(record.timeToBlockExpire));
      throw new ThrottlerException("Too many login attempts for this account");
    }

    return true;
  }
}
