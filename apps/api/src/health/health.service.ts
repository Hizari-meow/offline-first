import { Injectable } from "@nestjs/common";
import { ENTITY_NAMES, SYNC_CORE_VERSION, isEntityName, type EntityName } from "sync-core";
import { PrismaService } from "../prisma/prisma.service";
import { RedisService } from "../redis/redis.service";

export interface HealthStatus {
  status: "ok";
  db: "up";
  redis: "up" | "disabled";
  syncCoreVersion: string;
  entities: EntityName[];
  transactionValid: boolean;
}

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getStatus(): Promise<HealthStatus> {
    await this.prisma.$queryRaw`SELECT 1`;
    const redisEnabled = this.redis.isEnabled();
    if (redisEnabled) {
      await this.redis.ping();
    }

    return {
      status: "ok",
      db: "up",
      redis: redisEnabled ? "up" : "disabled",
      syncCoreVersion: SYNC_CORE_VERSION,
      entities: [...ENTITY_NAMES],
      transactionValid: isEntityName("transaction"),
    };
  }
}
