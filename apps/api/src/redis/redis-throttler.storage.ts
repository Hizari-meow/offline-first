import { Injectable } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import type { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";
import { BoundedMemoryThrottlerStorage } from "./in-memory-throttler.storage";
import { RedisService } from "./redis.service";

const INCREMENT_LUA = `
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]))
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]))
  pttl = tonumber(ARGV[1])
end
return { hits, pttl }
`;

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
  private static readonly WARN_INTERVAL_MS = 10_000;
  private lastWarnAtMs: number | null = null;
  private suppressedWarnings = 0;
  private readonly memoryFallback = new BoundedMemoryThrottlerStorage(10_000);

  constructor(private readonly redis: RedisService) {}

  resetMemoryFallback(): void {
    this.memoryFallback.clear();
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!this.redis.isEnabled()) {
      return this.memoryFallback.increment(key, ttl, limit, blockDuration, throttlerName);
    }

    const windowMs = Math.max(1000, blockDuration > 0 ? Math.max(ttl, blockDuration) : ttl);
    const redisKey = `throttle:${throttlerName}:${key}`;

    try {
      const raw = (await this.redis.getClient().eval(INCREMENT_LUA, 1, redisKey, windowMs)) as [
        number | string,
        number | string,
      ];

      const totalHits = Number(raw[0]);
      const pttlMs = Math.max(1, Number(raw[1]));
      const timeToExpire = Math.ceil(pttlMs / 1000);
      const isBlocked = totalHits > limit;

      return {
        totalHits,
        timeToExpire,
        isBlocked,
        timeToBlockExpire: isBlocked ? timeToExpire : 0,
      };
    } catch (err) {
      // ADR-0011 (Accepted): Fail-open khi Redis mất kết nối + giới hạn tần suất log cảnh báo (tối đa 1 lần / 10s).
      const now = Date.now();
      if (
        this.lastWarnAtMs === null ||
        now - this.lastWarnAtMs >= RedisThrottlerStorage.WARN_INTERVAL_MS
      ) {
        const suppressedNote =
          this.suppressedWarnings > 0 ? ` [suppressed=${this.suppressedWarnings}]` : "";
        console.warn(
          `[rate-limit] Redis unavailable, failing open (${throttlerName})${suppressedNote}: ${(err as Error).message}`,
        );
        this.lastWarnAtMs = now;
        this.suppressedWarnings = 0;
      } else {
        this.suppressedWarnings += 1;
      }
      return {
        totalHits: 1,
        timeToExpire: Math.max(1, Math.ceil(windowMs / 1000)),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
