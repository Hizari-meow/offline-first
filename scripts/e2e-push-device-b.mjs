#!/usr/bin/env node
import { randomUUID } from "node:crypto";

const API_URL = process.env.E2E_API_URL ?? "http://127.0.0.1:3000";
const EMAIL = process.env.E2E_EMAIL ?? "e2e-sync@example.com";
const PASSWORD = process.env.E2E_PASSWORD ?? "StrongPass123!";
const DEVICE_B_ID = "01950000-0000-7000-8000-eeeeeeeeeeee";

function makeHlc(wallMs) {
  return `${String(wallMs).padStart(15, "0")}-0000-${DEVICE_B_ID}`;
}

async function jsonFetch(path, opts = {}) {
  const res = await fetch(`${API_URL}${path}`, opts);
  const text = await res.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${path}: ${JSON.stringify(body)}`);
  }
  return body;
}

async function pullAll(token) {
  let cursor = 0;
  const all = [];
  for (;;) {
    const page = await jsonFetch(`/sync/pull?since=${cursor}&limit=200`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    all.push(...page.changes);
    cursor = page.nextCursor;
    if (!page.hasMore) break;
  }
  return all;
}

async function main() {
  if (process.argv.includes("--verify-deleted")) {
    const res = await fetch(`${API_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    if (res.status !== 401) {
      throw new Error(`Expected HTTP 401 after DELETE /me for ${EMAIL}, got ${res.status}`);
    }
    console.log(`[e2e-device-b] Verified account ${EMAIL} was deleted (POST /auth/login -> 401).`);
    return;
  }

  const verifyIdx = process.argv.indexOf("--verify-note");
  const verifyNote = verifyIdx >= 0 ? process.argv[verifyIdx + 1] : null;

  const login = await jsonFetch("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  const token = login.accessToken;

  if (verifyNote) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const changes = await pullAll(token);
      const found = changes.some(
        (c) =>
          c.entity === "transaction" &&
          c.record.deleted_at === null &&
          c.record.note === verifyNote,
      );
      if (found) {
        console.log(`[e2e-device-b] Verified tx "${verifyNote}" synced to PostgreSQL.`);
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`Timed out waiting for tx "${verifyNote}" in PostgreSQL`);
  }

  const changes = await pullAll(token);
  const wallets = changes.filter((c) => c.entity === "wallet" && c.record.deleted_at === null);
  const categories = changes.filter((c) => c.entity === "category" && c.record.deleted_at === null);
  const budgets = changes.filter((c) => c.entity === "budget" && c.record.deleted_at === null);
  const txs = changes.filter((c) => c.entity === "transaction" && c.record.deleted_at === null);

  const archivedWallet = wallets.find((w) => w.record.name === "Vi Tiet Kiem");
  const customCat = categories.find((c) => c.record.name === "Sach vo");
  const firstTx = txs.find((t) => t.record.note === "Bun bo Hue");
  const budget2m = budgets.find((b) => Number(b.record.limit_minor) === 2_000_000);

  if (!archivedWallet?.record.archived) {
    throw new Error(
      `Expected archived wallet "Vi Tiet Kiem" on server, found ${JSON.stringify(archivedWallet)}`,
    );
  }
  if (!customCat) {
    throw new Error('Expected custom category "Sach vo" on server');
  }
  if (!firstTx || Number(firstTx.record.amount_minor) !== 55_000) {
    throw new Error(
      `Expected offline tx "Bun bo Hue" (55000) on server, found ${JSON.stringify(firstTx)}`,
    );
  }
  if (!budget2m) {
    throw new Error("Expected 2,000,000 budget on server");
  }

  const targetWallet = wallets.find((w) => !w.record.archived) ?? wallets[0];
  if (!targetWallet) {
    throw new Error("No wallet found on server for Device B push");
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const localDate = nowIso.slice(0, 10);
  const hlc = makeHlc(nowMs);
  const newTxId = randomUUID();

  const pushRes = await jsonFetch("/sync/push", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      deviceId: DEVICE_B_ID,
      ops: [
        {
          opId: randomUUID(),
          entity: "transaction",
          payload: {
            id: newTxId,
            wallet_id: targetWallet.record.id,
            to_wallet_id: null,
            category_id: customCat.record.id,
            type: "expense",
            amount_minor: 88_000,
            occurred_at: nowIso,
            occurred_local_date: localDate,
            note: "Ca phe Tu May B",
            deleted_at: null,
            created_at: nowIso,
            updated_at: nowIso,
            field_clock: {
              wallet_id: hlc,
              to_wallet_id: hlc,
              category_id: hlc,
              type: hlc,
              amount_minor: hlc,
              occurred_at: hlc,
              occurred_local_date: hlc,
              note: hlc,
            },
          },
        },
      ],
    }),
  });

  if (pushRes.results?.[0]?.status !== "applied") {
    throw new Error(`Device B push failed: ${JSON.stringify(pushRes)}`);
  }
  console.log(
    `[e2e-device-b] Verified Device A initial sync & pushed tx "${newTxId}" (serverVersion=${pushRes.results[0].serverVersion}).`,
  );
}

main().catch((err) => {
  console.error("[e2e-device-b] ERROR:", err);
  process.exit(1);
});
