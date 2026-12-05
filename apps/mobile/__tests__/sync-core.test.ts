import { isEntityName, SYNC_CORE_VERSION } from "sync-core";
import { getBootstrapSyncInfo } from "../src/lib/sync-info";

describe("mobile sync-core integration", () => {
  it("imports and runs sync-core contracts inside jest-expo", () => {
    const info = getBootstrapSyncInfo();
    expect(info.syncCoreVersion).toBe(SYNC_CORE_VERSION);
    expect(info.entities).toEqual([
      "transaction",
      "wallet",
      "category",
      "budget",
    ]);
    expect(info.supportsTransaction).toBe(true);
    expect(isEntityName("invalid")).toBe(false);
  });
});
