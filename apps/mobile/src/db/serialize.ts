import type { DbClient, DbExecutor, SqlParam } from "./types";

const TX_PRAGMA_SQL = "PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;";

/**
 * Tuần tự hóa mọi thao tác ghi (`runAsync`, `execAsync`, `withExclusiveTransactionAsync`)
 * theo hàng đợi FIFO trên một handle DB để tránh xung đột `SQLITE_BUSY` khi
 * `expo-sqlite` mở kết nối `Transaction` phụ (`useNewConnection: true`), đồng thời đặt
 * `PRAGMA busy_timeout = 5000` trên từng kết nối transaction mới mở.
 */
export function wrapSerializedDbClient(rawDb: DbClient): DbClient {
  let writeChain: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = writeChain.then(work, work);
    writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  return {
    runAsync: (source: string, ...params: SqlParam[]) =>
      enqueue(() => rawDb.runAsync(source, ...params)),
    getFirstAsync: <T>(source: string, ...params: SqlParam[]) =>
      rawDb.getFirstAsync<T>(source, ...params),
    getAllAsync: <T>(source: string, ...params: SqlParam[]) =>
      rawDb.getAllAsync<T>(source, ...params),
    execAsync: (source: string) => enqueue(() => rawDb.execAsync(source)),
    withExclusiveTransactionAsync: <T>(fn: (txn: DbExecutor) => Promise<T>): Promise<T> =>
      enqueue(async () => {
        let result!: T;
        await rawDb.withExclusiveTransactionAsync(async (txn) => {
          await txn.execAsync(TX_PRAGMA_SQL);
          result = await fn(txn);
        });
        return result;
      }),
  };
}
