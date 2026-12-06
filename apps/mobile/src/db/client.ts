import type { EntityName } from "sync-core";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import { emitDbChanges } from "./events";
import type { DbClient, SecureStoreAdapter } from "./types";

const ENTITY_BY_TABLE: Readonly<Record<string, EntityName>> = {
  wallets: "wallet",
  categories: "category",
  transactions: "transaction",
  budgets: "budget",
};

let cachedDb: SQLite.SQLiteDatabase | null = null;
let listenerSubscribed = false;

export function getDb(): DbClient {
  if (!cachedDb) {
    cachedDb = SQLite.openDatabaseSync("expense.db", { enableChangeListener: true });
    if (!listenerSubscribed) {
      listenerSubscribed = true;
      SQLite.addDatabaseChangeListener((event) => {
        const entity = ENTITY_BY_TABLE[event.tableName];
        if (entity) {
          emitDbChanges([entity]);
        }
      });
    }
  }
  return cachedDb as unknown as DbClient;
}

export function getSecureStore(): SecureStoreAdapter {
  return {
    getItemAsync: (key) => SecureStore.getItemAsync(key),
    setItemAsync: (key, value) => SecureStore.setItemAsync(key, value),
    deleteItemAsync: (key) => SecureStore.deleteItemAsync(key),
  };
}
