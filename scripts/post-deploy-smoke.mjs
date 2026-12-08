#!/usr/bin/env node
import { randomUUID } from "node:crypto";

const rawBaseUrl = process.env.SMOKE_API_URL?.trim();
if (!rawBaseUrl) {
  console.error("Missing required env var SMOKE_API_URL (e.g. https://your-api.onrender.com)");
  process.exit(1);
}
const baseUrl = rawBaseUrl.replace(/\/+$/, "");

const runId = (
  process.env.SMOKE_RUN_ID?.trim() ||
  `${process.env.GITHUB_RUN_ID ?? Date.now()}-${randomUUID().slice(0, 8)}`
).replace(/[^a-zA-Z0-9_-]/g, "");

const healthTimeoutMs = Number(process.env.SMOKE_HEALTH_TIMEOUT_MS ?? 120_000);
const email = `smoke-${runId}@smoke.expensetracker.invalid`;
const password = `SmokePass!${randomUUID()}`;

function log(message) {
  process.stdout.write(`[smoke] ${message}\n`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeHlc(wallMs, counter, deviceId) {
  return `${String(wallMs).padStart(15, "0")}-${counter.toString(16).padStart(4, "0")}-${deviceId}`;
}

async function fetchJson(path, init = {}, token) {
  const headers = {
    "Content-Type": "application/json",
    ...(init.headers ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(45_000),
  });
  const text = await res.text();
  let body = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, body };
}

async function cleanupTestAccount(accessToken, accountPassword) {
  const del = await fetchJson(
    "/me",
    {
      method: "DELETE",
      body: JSON.stringify({ password: accountPassword }),
    },
    accessToken,
  );
  if (del.status !== 200 || del.body?.deleted !== true) {
    throw new Error(`DELETE /me cleanup failed (${del.status}): ${JSON.stringify(del.body)}`);
  }
  const checkMe = await fetchJson("/me", { method: "GET" }, accessToken);
  if (checkMe.status !== 401) {
    throw new Error(`Expected GET /me=401 after deletion, got ${checkMe.status}`);
  }
  log("DELETE /me cleanup OK (test user removed and token revoked)");
}

async function waitForHealth() {
  const deadline = Date.now() + healthTimeoutMs;
  let attempt = 0;
  let lastError = "no attempt yet";
  while (Date.now() < deadline) {
    attempt += 1;
    try {
      const { status, body } = await fetchJson("/health", { method: "GET" });
      if (status === 200 && body && body.status === "ok" && body.db === "up") {
        log(`GET /health OK (attempt ${attempt}, redis=${body.redis})`);
        return;
      }
      lastError = `HTTP ${status}: ${JSON.stringify(body)}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await sleep(3000);
  }
  throw new Error(`Health check timed out after ${healthTimeoutMs}ms: ${lastError}`);
}

async function main() {
  log(`Starting post-deploy smoke against ${baseUrl} (runId=${runId}, email=${email})`);
  await waitForHealth();

  let accessToken = null;
  let cleanupError = null;

  try {
    const reg = await fetchJson("/auth/register", {
      method: "POST",
      body: JSON.stringify({ email, password, timezone: "Asia/Ho_Chi_Minh" }),
    });
    if (reg.status !== 201 || !reg.body?.accessToken) {
      throw new Error(`POST /auth/register failed (${reg.status}): ${JSON.stringify(reg.body)}`);
    }
    accessToken = reg.body.accessToken;
    log("POST /auth/register OK");

    const loginStart = Date.now();
    const login = await fetchJson("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    const loginMs = Date.now() - loginStart;
    if (login.status !== 200 || !login.body?.accessToken) {
      throw new Error(`POST /auth/login failed (${login.status}): ${JSON.stringify(login.body)}`);
    }
    accessToken = login.body.accessToken;
    log(`POST /auth/login OK (${loginMs}ms)`);

    const deviceA = randomUUID();
    const deviceB = randomUUID();
    for (const deviceId of [deviceA, deviceB]) {
      const dev = await fetchJson(
        "/devices",
        {
          method: "POST",
          body: JSON.stringify({ deviceId, platform: "android" }),
        },
        accessToken,
      );
      if (dev.status !== 200 && dev.status !== 201) {
        throw new Error(`POST /devices failed (${dev.status}): ${JSON.stringify(dev.body)}`);
      }
    }

    const baseWall = Date.now();
    const isoNow = new Date(baseWall).toISOString();
    const localDate = isoNow.slice(0, 10);
    const walletId = randomUUID();
    const categoryId = randomUUID();
    const walletClock = makeHlc(baseWall, 1, deviceA);
    const categoryClock = makeHlc(baseWall, 2, deviceA);

    const seedPush = await fetchJson(
      "/sync/push",
      {
        method: "POST",
        body: JSON.stringify({
          deviceId: deviceA,
          ops: [
            {
              opId: randomUUID(),
              entity: "wallet",
              entityId: walletId,
              payload: {
                id: walletId,
                name: "Smoke Wallet",
                currency: "VND",
                opening_balance_minor: 1_000_000,
                archived: false,
                deleted_at: null,
                created_at: isoNow,
                updated_at: isoNow,
                field_clock: {
                  name: walletClock,
                  currency: walletClock,
                  opening_balance_minor: walletClock,
                  archived: walletClock,
                },
              },
            },
            {
              opId: randomUUID(),
              entity: "category",
              entityId: categoryId,
              payload: {
                id: categoryId,
                parent_id: null,
                name: "Smoke Food",
                type: "expense",
                icon: "restaurant",
                color: "#E11D48",
                deleted_at: null,
                created_at: isoNow,
                updated_at: isoNow,
                field_clock: {
                  parent_id: categoryClock,
                  name: categoryClock,
                  type: categoryClock,
                  icon: categoryClock,
                  color: categoryClock,
                },
              },
            },
          ],
        }),
      },
      accessToken,
    );

    if (seedPush.status !== 200 || seedPush.body?.results?.length !== 2) {
      throw new Error(`Seed push failed (${seedPush.status}): ${JSON.stringify(seedPush.body)}`);
    }
    for (const item of seedPush.body.results) {
      if (item.status !== "applied") {
        throw new Error(`Seed op rejected: ${JSON.stringify(item)}`);
      }
    }

    const buildTxOps = (deviceId, count, counterBase) =>
      Array.from({ length: count }, (_, idx) => {
        const txId = randomUUID();
        const hlc = makeHlc(baseWall + 100 + idx, counterBase + idx, deviceId);
        return {
          opId: randomUUID(),
          entity: "transaction",
          entityId: txId,
          payload: {
            id: txId,
            wallet_id: walletId,
            to_wallet_id: null,
            category_id: categoryId,
            type: "expense",
            amount_minor: 25_000 + idx * 1000,
            occurred_at: isoNow,
            occurred_local_date: localDate,
            note: `Smoke ${deviceId.slice(0, 6)} #${idx}`,
            deleted_at: null,
            created_at: isoNow,
            updated_at: isoNow,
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
        };
      });

    const opsA = buildTxOps(deviceA, 3, 10);
    const opsB = buildTxOps(deviceB, 3, 20);

    // Chạy 2 POST /sync/push song song cho CÙNG một user để kiểm chứng khóa FOR UPDATE qua pooler thật.
    const [resA, resB] = await Promise.all([
      fetchJson(
        "/sync/push",
        { method: "POST", body: JSON.stringify({ deviceId: deviceA, ops: opsA }) },
        accessToken,
      ),
      fetchJson(
        "/sync/push",
        { method: "POST", body: JSON.stringify({ deviceId: deviceB, ops: opsB }) },
        accessToken,
      ),
    ]);

    for (const [label, res] of [
      ["Device A", resA],
      ["Device B", resB],
    ]) {
      if (res.status !== 200 || res.body?.results?.length !== 3) {
        throw new Error(
          `${label} parallel push failed (${res.status}): ${JSON.stringify(res.body)}`,
        );
      }
      for (const item of res.body.results) {
        if (item.status !== "applied") {
          throw new Error(`${label} parallel op rejected: ${JSON.stringify(item)}`);
        }
      }
    }
    log("Parallel POST /sync/push (same user, 2 devices) OK");

    const pull = await fetchJson("/sync/pull?since=0&limit=100", { method: "GET" }, accessToken);
    if (pull.status !== 200 || !Array.isArray(pull.body?.changes)) {
      throw new Error(`GET /sync/pull failed (${pull.status}): ${JSON.stringify(pull.body)}`);
    }

    const versions = pull.body.changes
      .map((c) => Number(c.serverVersion ?? c.record?.server_version))
      .sort((a, b) => a - b);
    const expectedVersions = [1, 2, 3, 4, 5, 6, 7, 8];
    if (JSON.stringify(versions) !== JSON.stringify(expectedVersions)) {
      throw new Error(
        `Unexpected serverVersion sequence across parallel pooler push: got=${JSON.stringify(versions)} expected=${JSON.stringify(expectedVersions)}`,
      );
    }
    log("GET /sync/pull OK (versions [1..8] strictly monotonic, no duplicates, no gaps)");

    // Replay idempotency check
    const replay = await fetchJson(
      "/sync/push",
      { method: "POST", body: JSON.stringify({ deviceId: deviceA, ops: opsA }) },
      accessToken,
    );
    if (
      replay.status !== 200 ||
      JSON.stringify(replay.body.results) !== JSON.stringify(resA.body.results)
    ) {
      throw new Error(`Idempotency replay mismatch: ${JSON.stringify(replay.body)}`);
    }
    const pullTail = await fetchJson("/sync/pull?since=8&limit=10", { method: "GET" }, accessToken);
    if (pullTail.status !== 200 || pullTail.body?.changes?.length !== 0) {
      throw new Error(
        `Expected empty pull tail after idempotent replay, got: ${JSON.stringify(pullTail.body)}`,
      );
    }
    log("Idempotency replay OK");
  } finally {
    if (accessToken) {
      try {
        await cleanupTestAccount(accessToken, password);
      } catch (err) {
        cleanupError = err;
      }
    }
  }

  if (cleanupError) {
    throw cleanupError;
  }
}

main().catch((err) => {
  console.error(
    `[smoke] FAILED: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
  );
  process.exit(1);
});
