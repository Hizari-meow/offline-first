import {
  ENTITY_NAMES,
  SYNC_CORE_VERSION,
  isEntityName,
  type EntityName,
} from "sync-core";

export interface BootstrapSyncInfo {
  syncCoreVersion: string;
  entities: EntityName[];
  supportsTransaction: boolean;
}

export function getBootstrapSyncInfo(): BootstrapSyncInfo {
  return {
    syncCoreVersion: SYNC_CORE_VERSION,
    entities: [...ENTITY_NAMES],
    supportsTransaction: isEntityName("transaction"),
  };
}
