export type SqlParam = string | number | null;

export interface DbExecutor {
  runAsync(source: string, ...params: SqlParam[]): Promise<unknown>;
  getFirstAsync<T>(source: string, ...params: SqlParam[]): Promise<T | null>;
  getAllAsync<T>(source: string, ...params: SqlParam[]): Promise<T[]>;
  execAsync(source: string): Promise<void>;
}

export interface DbClient extends DbExecutor {
  withExclusiveTransactionAsync(task: (txn: DbExecutor) => Promise<void>): Promise<void>;
}

export interface SecureStoreAdapter {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}
