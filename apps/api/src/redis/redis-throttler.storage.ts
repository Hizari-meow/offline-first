import { Injectable } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import type { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";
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
  constructor(private readonly redis: RedisService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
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
      // ADR-0011 (Proposed): Fail-open khi Redis mất kết nối để không làm tê liệt auth/sync, nhưng log cảnh báo ngay.
      console.warn(
        `[rate-limit] Redis unavailable, failing open (${throttlerName}): ${(err as Error).message}`,
      );
      return {
        totalHits: 1,
        timeToExpire: Math.max(1, Math.ceil(windowMs / 1000)),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
