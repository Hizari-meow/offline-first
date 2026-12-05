import { Injectable } from "@nestjs/common";
import {
  ENTITY_NAMES,
  SYNC_CORE_VERSION,
  isEntityName,
  type EntityName,
} from "sync-core";

export interface HealthStatus {
  status: "ok";
  syncCoreVersion: string;
  entities: EntityName[];
  transactionValid: boolean;
}

@Injectable()
export class HealthService {
  getStatus(): HealthStatus {
    return {
      status: "ok",
      syncCoreVersion: SYNC_CORE_VERSION,
      entities: [...ENTITY_NAMES],
      transactionValid: isEntityName("transaction"),
    };
  }
}
