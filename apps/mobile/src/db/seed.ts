import { seedEntityId } from "../domain";
import { createClock } from "../sync/clock";
import { mutateBatch, type MutateBatchItem } from "../sync/mutate";
import type { DbClient } from "./types";

interface SeedCategorySpec {
  key: string;
  name: string;
  type: "income" | "expense";
  icon: string;
  color: string;
  parentKey: string | null;
}

const DEFAULT_CATEGORIES: readonly SeedCategorySpec[] = [
  {
    key: "default:category:food",
    name: "Ăn uống",
    type: "expense",
    icon: "restaurant-outline",
    color: "#E11D48",
    parentKey: null,
  },
  {
    key: "default:category:food:coffee",
    name: "Cà phê",
    type: "expense",
    icon: "cafe-outline",
    color: "#F97316",
    parentKey: "default:category:food",
  },
  {
    key: "default:category:transport",
    name: "Di chuyển",
    type: "expense",
    icon: "car-outline",
    color: "#0284C7",
    parentKey: null,
  },
  {
    key: "default:category:bills",
    name: "Hóa đơn",
    type: "expense",
    icon: "receipt-outline",
    color: "#D97706",
    parentKey: null,
  },
  {
    key: "default:category:shopping",
    name: "Mua sắm",
    type: "expense",
    icon: "bag-handle-outline",
    color: "#0D9488",
    parentKey: null,
  },
  {
    key: "default:category:salary",
    name: "Lương",
    type: "income",
    icon: "cash-outline",
    color: "#059669",
    parentKey: null,
  },
  {
    key: "default:category:bonus",
    name: "Thưởng",
    type: "income",
    icon: "gift-outline",
    color: "#10B981",
    parentKey: null,
  },
];

export async function seedDefaults(db: DbClient): Promise<void> {
  const done = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM sync_state WHERE key = 'seed_v1_done'",
  );
  if (done?.value === "1") return;

  const seedClock = createClock("seed");
  const items: MutateBatchItem[] = [
    {
      entity: "wallet",
      origin: "seed",
      patch: {
        id: seedEntityId("default:wallet:cash"),
        name: "Tiền mặt",
        currency: "VND",
        opening_balance_minor: 0,
        archived: false,
      },
    },
    ...DEFAULT_CATEGORIES.map((cat): MutateBatchItem => ({
      entity: "category",
      origin: "seed",
      patch: {
        id: seedEntityId(cat.key),
        name: cat.name,
        type: cat.type,
        icon: cat.icon,
        color: cat.color,
        parent_id: cat.parentKey ? seedEntityId(cat.parentKey) : null,
      },
    })),
  ];

  await mutateBatch(db, seedClock, items);
  await db.runAsync(
    `INSERT INTO sync_state (key, value) VALUES ('seed_v1_done', '1')
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
}
