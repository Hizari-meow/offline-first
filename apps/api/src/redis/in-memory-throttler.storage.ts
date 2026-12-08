import type { ThrottlerStorage } from "@nestjs/throttler";
import type { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";

interface MemoryEntry {
  hits: number;
  expiresAtMs: number;
}

/**
 * Bộ lưu rate limit trong RAM cho deploy 1 instance không cần Redis (ADR-0015).
 * Giới hạn số key tối đa và dọn key hết hạn để không rò rỉ bộ nhớ dưới tải spam IP.
 */
export class BoundedMemoryThrottlerStorage implements ThrottlerStorage {
  private readonly store = new Map<string, MemoryEntry>();

  constructor(private readonly maxKeys = 10_000) {
    if (!Number.isInteger(maxKeys) || maxKeys < 1) {
      throw new Error("maxKeys must be a positive integer");
    }
  }

  size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const windowMs = Math.max(1000, blockDuration > 0 ? Math.max(ttl, blockDuration) : ttl);
    const fullKey = `${throttlerName}:${key}`;
    const now = Date.now();

    let entry = this.store.get(fullKey);
    if (entry && entry.expiresAtMs <= now) {
      this.store.delete(fullKey);
      entry = undefined;
    }

    if (!entry) {
      if (this.store.size >= this.maxKeys) {
        this.sweepExpired(now);
      }
      while (this.store.size >= this.maxKeys) {
        const oldestKey = this.store.keys().next().value;
        if (oldestKey === undefined) break;
        this.store.delete(oldestKey);
      }
      entry = { hits: 0, expiresAtMs: now + windowMs };
    }

    entry.hits += 1;
    // Cập nhật thứ tự chèn để giữ chính sách LRU đơn giản khi tràn maxKeys
    this.store.delete(fullKey);
    this.store.set(fullKey, entry);

    const remainingMs = Math.max(1, entry.expiresAtMs - now);
    const timeToExpire = Math.ceil(remainingMs / 1000);
    const isBlocked = entry.hits > limit;

    return {
      totalHits: entry.hits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire: isBlocked ? timeToExpire : 0,
    };
  }

  private sweepExpired(now: number): void {
    for (const [k, v] of this.store.entries()) {
      if (v.expiresAtMs <= now) {
        this.store.delete(k);
      }
    }
  }
}
