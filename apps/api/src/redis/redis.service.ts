import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";
import { getEnv } from "../config/env";

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly client: Redis | null;

  constructor() {
    const env = getEnv();
    this.client = env.REDIS_URL
      ? new Redis(env.REDIS_URL, {
          maxRetriesPerRequest: 3,
          enableReadyCheck: true,
        })
      : null;
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  getClient(): Redis {
    if (!this.client) {
      throw new Error("Redis is disabled (REDIS_URL not set)");
    }
    return this.client;
  }

  async ping(): Promise<"PONG" | "DISABLED"> {
    if (!this.client) {
      return "DISABLED";
    }
    return (await this.client.ping()) as "PONG";
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client && this.client.status !== "end") {
      await this.client.quit();
    }
  }
}
