# System Design: App quản lý chi tiêu cá nhân (Offline-first)

> Stack: React Native (Expo) + SQLite · NestJS + PostgreSQL · TypeScript xuyên suốt
> Tài liệu gồm 6 phần:
> **A.** Phân tích system design · **B.** Sync engine (thuật toán + code TypeScript) · **C.** Cấu trúc thư mục mobile + backend · **D.** ERD + DDL đầy đủ · **E.** Truy vấn thống kê · **F.** Checklist và cách trình bày với nhà tuyển dụng

---

# PHẦN A. PHÂN TÍCH SYSTEM DESIGN

## A1. Chốt phạm vi

**Chức năng cốt lõi (MVP)**
- Ghi giao dịch thu / chi / chuyển ví: số tiền, danh mục, ví, ngày, ghi chú
- Quản lý ví (tiền mặt, ngân hàng) và danh mục
- Ngân sách theo tháng / danh mục, cảnh báo khi vượt
- Thống kê theo tháng, danh mục, xu hướng
- Đăng nhập, dùng nhiều thiết bị cùng một tài khoản
- **Dùng đầy đủ khi offline**, có mạng thì tự đồng bộ

**Cố tình bỏ ra ngoài phạm vi:** kết nối ngân hàng, chia hóa đơn nhóm, đa tiền tệ có tỷ giá lịch sử, OCR hóa đơn, chuyển ví khác loại tiền tệ. Nêu rõ phần bỏ ra cũng là một cách thể hiện tư duy thiết kế.

**Yêu cầu phi chức năng**

| Yếu tố | Mục tiêu |
|---|---|
| Độ trễ thao tác | Ghi giao dịch phản hồi dưới 100ms (ghi local, không chờ mạng) |
| Khả dụng | Đọc / ghi 100% khi offline |
| Nhất quán | Eventual consistency giữa các thiết bị, hội tụ về cùng một trạng thái |
| Độ bền | Không mất giao dịch đã ghi, kể cả khi app bị kill giữa chừng |
| Bảo mật | Mã hóa đường truyền, token an toàn, cách ly dữ liệu theo user |
| Quy mô thiết kế | ~100k user, mỗi người ~10 giao dịch/ngày |

## A2. Kiến trúc tổng thể

```
┌──────────────────── MOBILE (React Native / Expo) ───────────────────┐
│  UI (screens)                                                        │
│     │ đọc / ghi                                                      │
│  Domain layer (use cases: addTransaction, computeBudget ...)         │
│     │                                                                │
│  SQLite (nguồn sự thật phía client)                                  │
│     │                      │                                         │
│     │                 Outbox (hàng đợi thay đổi chờ gửi)             │
│     │                      │                                         │
│  Sync Engine ── theo dõi mạng, retry, backoff ───────────┐           │
└──────────────────────────────────────────────────────────┼───────────┘
                                                           │ HTTPS
┌──────────────────────── BACKEND ─────────────────────────▼───────────┐
│  NestJS                                                               │
│   ├─ Auth (JWT + refresh token rotation)                              │
│   ├─ Sync (push / pull)                                               │
│   ├─ Report (tùy chọn)                                                │
│   └─ Notification (push)                                              │
│  PostgreSQL (nguồn sự thật phía server)     Redis (rate limit, cache) │
└───────────────────────────────────────────────────────────────────────┘
```

**Nguyên tắc vàng:** UI **không bao giờ** gọi API trực tiếp. UI chỉ đọc / ghi SQLite local. Sync engine là tiến trình nền tách biệt, lo việc đưa dữ liệu lên / xuống. Mạng chậm hay mất không ảnh hưởng trải nghiệm.

## A3. Phía client

- **SQLite (expo-sqlite)** làm nguồn sự thật phía client. Không dùng AsyncStorage cho dữ liệu chính vì không có truy vấn, không có transaction, chậm khi dữ liệu lớn. Thống kê cần `GROUP BY` / `SUM`, SQLite làm rất tốt ngay trên máy.
- **Các lựa chọn thay thế (nên biết để trả lời phỏng vấn):**
  - WatermelonDB: có sẵn sync, hiệu năng tốt nhưng bạn học được ít hơn
  - PowerSync / ElectricSQL: sync làm sẵn, mạnh nhưng che mất phần bạn muốn khoe
- **Khuyến nghị: tự viết sync engine.** Đó là thứ bạn kể được 30 phút trong phỏng vấn.
- **State:** Zustand cho state UI; dữ liệu đọc qua truy vấn SQLite có cơ chế thông báo khi bảng đổi (tự phát sự kiện hoặc `addDatabaseChangeListener` của expo-sqlite).
- **Tiền luôn là số nguyên** (`amount_minor`). VND không có phần thập phân nên 50.000đ lưu là `50000`; USD lưu theo cent. Không dùng float vì `0.1 + 0.2 ≠ 0.3`.
- **ID sinh ở client:** UUID v7 (hoặc ULID), không dùng auto-increment vì hai thiết bị offline sẽ trùng id. UUID v7 có thành phần thời gian nên index B-tree vẫn hiệu quả. Trên React Native cần `react-native-get-random-values` để có nguồn ngẫu nhiên.

## A4. Các quyết định dữ liệu quan trọng

1. **Soft delete (tombstone):** xóa hẳn dòng thì thiết bị khác không biết dòng đó đã bị xóa. Giữ `deleted_at`, dọn định kỳ.
2. **Số dư ví không lưu, mà tính ra** từ các giao dịch. Nếu lưu cột `balance` rồi cộng / trừ, hai thiết bị offline cùng sửa sẽ ghi đè nhau và sai số dư.
3. **Mốc ngày để thống kê:** lưu `occurred_at` (UTC) **và** `occurred_local_date` (`YYYY-MM-DD` theo múi giờ lúc tạo). Nhóm báo cáo theo `occurred_local_date`. Nếu nhóm theo UTC, giao dịch 23:30 ngày 31/12 giờ Việt Nam sẽ bị tính sang 1/1.
4. **Chuyển ví (transfer):** một dòng duy nhất có `wallet_id` (nguồn) và `to_wallet_id` (đích). Không tính vào thu / chi trong báo cáo.
5. **Schema chốt cuối cùng nằm ở Phần D.**

## A5. Đồng bộ: mô hình tổng quát

Kiểu **outbox + pull theo cursor**, đồng bộ dựa trên **trạng thái** (state-based, gửi nguyên bản ghi kèm đồng hồ từng trường):

1. **Ghi local trước:** thay đổi nghiệp vụ và dòng outbox ghi trong **cùng một transaction SQLite**, tránh trường hợp ghi dữ liệu mà quên ghi outbox.
2. **Push:** có mạng thì gửi outbox lên server theo lô.
3. **Pull:** hỏi server "từ `server_version` X đến nay có gì mới" rồi áp dụng vào local.
4. **Kích hoạt đồng bộ khi:** có mạng lại, app mở lên, sau mỗi lần ghi local (debounce), kéo để refresh, theo chu kỳ.

**Đảm bảo bắt buộc**
- *Idempotency:* mỗi op có `op_id`; server lưu `op_id` đã xử lý và trả lại kết quả cũ nếu gặp lại.
- *Cursor do server cấp:* không dùng timestamp client làm cursor vì đồng hồ điện thoại lệch hoặc bị chỉnh tay sẽ làm sót dữ liệu.
- *Hội tụ:* hàm merge phải **giao hoán, kết hợp, lũy đẳng** (xem phần test ở B8).

## A6. Xử lý xung đột

| Chiến lược | Đánh giá |
|---|---|
| Last-Write-Wins cấp **bản ghi** | Dễ nhưng mất sửa đổi đồng thời ở trường khác |
| **Last-Write-Wins cấp trường + Hybrid Logical Clock** | **Chọn cái này.** A đổi `note`, B đổi `amount` thì giữ cả hai |
| CRDT (Automerge, Yjs) | Quá nặng cho dữ liệu dạng bảng |
| Hỏi người dùng | Tốt cho dữ liệu quan trọng, nhưng UI phức tạp |

**Quy tắc cho trường hợp đặc biệt**
- Xóa vs sửa đồng thời: **xóa thắng** (tombstone là vĩnh viễn; "khôi phục" tạo bản ghi mới).
- Xóa danh mục đang có giao dịch: không cho xóa cứng; xóa mềm danh mục (tombstone), chuyển giao dịch sang "Chưa phân loại" (`category_id = null`), tách danh mục con lên cấp 1 (cây tối đa 2 cấp), và xóa mềm ngân sách gắn với danh mục đó (chi tiết tại `docs/adr/0003-category-hierarchy-and-deletion-policy.md`).
- Hai thiết bị cùng tạo ngân sách tháng 12 cho "Ăn uống": ràng buộc unique `(user_id, category_id, period)`; khi trùng thì giữ bản có id nhỏ hơn, bản kia bị gộp (đánh dấu xóa).
- Đồng hồ ở tương lai quá xa: server kẹp lại (xem B3).

## A7. Thống kê

Tính ngay trên SQLite local (nhanh, chạy offline). Server chỉ làm báo cáo khi có web dashboard hoặc xuất báo cáo. Truy vấn mẫu ở Phần E. Thư viện biểu đồ: `victory-native` (Skia, mượt) hoặc `react-native-gifted-charts` (dễ dùng).

## A8. Backend

**Endpoint**
```
POST   /auth/register | /auth/login | /auth/refresh | /auth/logout
POST   /sync/push
GET    /sync/pull
GET    /me
POST   /devices            (đăng ký push token)
DELETE /me                 (xóa tài khoản + toàn bộ dữ liệu)
```

Mobile chỉ đi qua `/sync/*` vì offline-first cần xử lý theo lô, có idempotency và cursor. CRUD từng bản ghi chậm, dễ lỗi và khó đảm bảo thứ tự.

**Khi nhận push:** bọc trong transaction, validate bằng Zod, kiểm tra wallet / category thuộc cùng user, **luôn lấy `user_id` từ token** (không tin client), cấp `server_version`.

## A9. Bảo mật

- **Token:** access token 15 phút; refresh token **xoay vòng** (rotation) và phát hiện tái sử dụng (token cũ bị dùng lại thì thu hồi cả họ token). Lưu bằng `expo-secure-store`, không dùng AsyncStorage.
- **Mật khẩu:** argon2id hoặc bcrypt.
- **IDOR:** mọi truy vấn đều có `WHERE user_id = <từ token>`. Đây là lỗi bảo mật phổ biến nhất.
- **Mã hóa local:** SQLCipher cho SQLite; tối thiểu khóa app bằng sinh trắc học / PIN (`expo-local-authentication`).
- **Rate limit** cho login và sync (Redis).
- **HTTPS bắt buộc**; certificate pinning là mục nâng cao.
- **Quyền riêng tư:** chức năng xuất và xóa toàn bộ dữ liệu người dùng.
- **E2EE:** hướng mở rộng (server chỉ lưu blob mã hóa). Đánh đổi: không tính báo cáo phía server, đổi mật khẩu phức tạp.

## A10. Vận hành

- Docker hóa backend; GitHub Actions chạy lint + test + build
- Deploy: Railway / Render / Fly.io (API), Neon / Supabase (Postgres), EAS Build (app)
- **Migration schema khi app cũ vẫn nằm trên máy người dùng:** version hóa schema SQLite (`PRAGMA user_version`), API tương thích ngược, có cơ chế bắt buộc cập nhật app khi quá cũ
- Giám sát: Sentry, log có cấu trúc, đếm op bị rejected, độ trễ sync
- Backup Postgres định kỳ

## A11. Bảng đánh đổi (dùng khi phỏng vấn)

| Quyết định | Lý do | Đánh đổi |
|---|---|---|
| SQLite local là nguồn sự thật phía client | Offline + truy vấn mạnh | Phải tự lo sync |
| Tự viết sync engine | Học sâu, khoe được | Tốn thời gian, nhiều edge case |
| LWW theo trường + HLC thay vì CRDT | Đủ dùng, đơn giản | Có thể mất một sửa đổi đồng thời ở **cùng** một trường |
| UUID v7 sinh ở client | Không đụng id khi offline | Id dài hơn |
| Tiền = số nguyên | Chính xác tuyệt đối | Cần hàm format |
| Số dư tính ra | Không lệch khi sync | Tốn tính toán (cache được) |
| Soft delete | Sync được việc xóa | Cần dọn rác định kỳ |
| Version per-user theo thứ tự commit | Pull không sót dữ liệu | Push của cùng một user bị tuần tự hóa (chấp nhận được) |

## A12. Lộ trình triển khai

1. **Local-only app:** SQLite, CRUD giao dịch / ví / danh mục, thống kê. Dùng được ngay, chưa cần server.
2. **Backend + auth**
3. **Push một chiều, rồi pull hai chiều** (một thiết bị)
4. **Xung đột + idempotency + retry**, thử với hai thiết bị / giả lập
5. **Ngân sách + cảnh báo + biểu đồ nâng cao**
6. **Test sync nghiêm túc + CI/CD + deploy**
7. **Hoàn thiện:** khóa sinh trắc học, xuất CSV, README có sơ đồ và video demo

Làm theo thứ tự này thì ở bất kỳ thời điểm nào bạn cũng có một app chạy được.

---

# PHẦN B. SYNC ENGINE: THUẬT TOÁN VÀ CODE TYPESCRIPT

## B1. Bức tranh tổng thể

```
        Thiết bị A                      Server                     Thiết bị B
   ┌───────────────┐             ┌─────────────────┐          ┌───────────────┐
   │ ghi local     │             │                 │          │               │
   │ + outbox      │──push(ops)─►│ idempotency     │          │               │
   │               │             │ validate        │          │               │
   │               │◄─results────│ merge theo field│          │               │
   │               │             │ cấp version     │          │               │
   │               │             │ (per-user)      │◄─pull────│ áp dụng merge │
   │ pull + merge  │◄─pull───────│                 │──changes►│ vào SQLite    │
   └───────────────┘             └─────────────────┘          └───────────────┘
```

Logic dùng chung giữa mobile và backend (HLC, merge, schema Zod) đặt trong **một package riêng `sync-core`** trong monorepo. Cùng một hàm `mergeRecord` chạy ở cả hai đầu nên hai phía không thể "hiểu khác nhau" về xung đột.

## B2. Hybrid Logical Clock (HLC)

HLC kết hợp đồng hồ vật lý và bộ đếm logic: luôn tăng đơn điệu, gần với giờ thật, và chịu được đồng hồ lệch. Chuỗi HLC được định dạng sao cho **so sánh chuỗi = so sánh thứ tự**.

```ts
// packages/sync-core/src/hlc.ts
export type Hlc = string; // "<wall 15 chữ số>-<counter hex 4>-<nodeId>"

const WALL_PAD = 15;
const COUNTER_PAD = 4;
export const MAX_DRIFT_MS = 24 * 60 * 60 * 1000; // lệch quá 24h so với giờ máy thì từ chối

export interface ParsedHlc {
  wall: number;
  counter: number;
  nodeId: string;
}

export function parseHlc(s: Hlc): ParsedHlc {
  const [wall, counter, ...rest] = s.split("-");
  return { wall: Number(wall), counter: parseInt(counter, 16), nodeId: rest.join("-") };
}

export function formatHlc(p: ParsedHlc): Hlc {
  return (
    String(p.wall).padStart(WALL_PAD, "0") +
    "-" +
    p.counter.toString(16).padStart(COUNTER_PAD, "0") +
    "-" +
    p.nodeId
  );
}

export function compareHlc(a: Hlc, b: Hlc): number {
  return a < b ? -1 : a > b ? 1 : 0; // nhờ padding nên so sánh chuỗi là đủ
}

export class HybridLogicalClock {
  private wall = 0;
  private counter = 0;

  /** nodeId = id của thiết bị, KHÔNG chứa dấu "-" nếu muốn parse gọn (hoặc cứ để, parse đã xử lý). */
  constructor(
    private readonly nodeId: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Khôi phục trạng thái đồng hồ đã lưu (gọi khi mở app). */
  restore(saved: Hlc | null): void {
    if (!saved) return;
    const p = parseHlc(saved);
    this.wall = p.wall;
    this.counter = p.counter;
  }

  /** Gọi mỗi khi tạo một thay đổi cục bộ. */
  tick(): Hlc {
    const phys = this.now();
    if (phys > this.wall) {
      this.wall = phys;
      this.counter = 0;
    } else {
      this.counter += 1; // đồng hồ máy đứng yên hoặc đi lùi: tăng counter
    }
    return this.snapshot();
  }

  /** Gọi khi nhận timestamp từ máy khác, để đồng hồ cục bộ không bao giờ "đi lùi" so với dữ liệu đã thấy. */
  receive(remote: Hlc): Hlc {
    const r = parseHlc(remote);
    const phys = this.now();
    if (r.wall - phys > MAX_DRIFT_MS) {
      throw new Error("HLC_DRIFT: timestamp từ xa nằm quá xa trong tương lai");
    }
    const maxWall = Math.max(phys, this.wall, r.wall);
    if (maxWall === this.wall && maxWall === r.wall) {
      this.counter = Math.max(this.counter, r.counter) + 1;
    } else if (maxWall === this.wall) {
      this.counter += 1;
    } else if (maxWall === r.wall) {
      this.counter = r.counter + 1;
    } else {
      this.counter = 0;
    }
    this.wall = maxWall;
    return this.snapshot();
  }

  snapshot(): Hlc {
    return formatHlc({ wall: this.wall, counter: this.counter, nodeId: this.nodeId });
  }
}
```

## B3. Kiểu dữ liệu và hàm merge (hàm thuần)

```ts
// packages/sync-core/src/types.ts
import type { Hlc } from "./hlc";

export const MERGEABLE_FIELDS = {
  transaction: [
    "wallet_id", "to_wallet_id", "category_id", "type",
    "amount_minor", "occurred_at", "occurred_local_date", "note",
  ],
  wallet: ["name", "currency", "opening_balance_minor", "archived"],
  category: ["name", "type", "icon", "color", "parent_id"],
  budget: ["category_id", "period", "limit_minor"],
} as const;

export type EntityName = keyof typeof MERGEABLE_FIELDS;
export const ENTITY_NAMES = Object.keys(MERGEABLE_FIELDS) as EntityName[];

export interface SyncRecord {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  /** đồng hồ cho TỪNG trường: { note: "...hlc", amount_minor: "...hlc" } */
  field_clock: Record<string, Hlc>;
  [field: string]: unknown;
}

export interface OutboxOp {
  opId: string;
  entity: EntityName;
  payload: SyncRecord;
}

export interface PushRequest {
  deviceId: string;
  ops: OutboxOp[];
}

export type PushResultItem =
  | { opId: string; status: "applied"; serverVersion: number }
  | { opId: string; status: "rejected"; reason: string };

export interface PushResponse {
  results: PushResultItem[];
}

export interface PulledChange {
  entity: EntityName;
  record: SyncRecord & { server_version: number };
}

export interface PullResponse {
  changes: PulledChange[];
  nextCursor: number;
  hasMore: boolean;
}
```

```ts
// packages/sync-core/src/merge.ts
import { compareHlc } from "./hlc";
import { MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "./types";

/**
 * Last-Write-Wins cấp trường.
 * - Mỗi trường mang HLC riêng; HLC lớn hơn thắng.
 * - created_at: lấy mốc sớm nhất (min) để bảo đảm giao hoán khi seed/upsert cùng ID.
 * - updated_at: lấy mốc muộn nhất (max) để phản ánh lần sửa cuối và bảo đảm giao hoán.
 * - deleted_at: "xóa thắng" (nếu cả hai cùng xóa thì lấy thời điểm sớm hơn để hàm giao hoán).
 * Tính chất cần đảm bảo (có test property-based ở B8):
 *   giao hoán:  merge(a, b) = merge(b, a)
 *   kết hợp:    merge(merge(a, b), c) = merge(a, merge(b, c))
 *   lũy đẳng:   merge(a, a) = a
 */
export function mergeRecord(
  entity: EntityName,
  local: SyncRecord | null,
  incoming: SyncRecord,
): SyncRecord {
  if (!local) return structuredCloneRecord(incoming);

  const merged = structuredCloneRecord(local);

  for (const f of MERGEABLE_FIELDS[entity]) {
    const lc = local.field_clock[f];
    const ic = incoming.field_clock[f];
    if (!ic) continue;
    if (!lc || compareHlc(ic, lc) > 0) {
      merged[f] = incoming[f];
      merged.field_clock[f] = ic;
    }
  }

  merged.created_at = pickMinIso(local.created_at, incoming.created_at);
  merged.updated_at = pickMaxIso(local.updated_at, incoming.updated_at);
  merged.deleted_at = pickDeletedAt(local.deleted_at, incoming.deleted_at);
  return merged;
}

function pickMinIso(a: string, b: string): string {
  return a <= b ? a : b;
}

function pickMaxIso(a: string, b: string): string {
  return a >= b ? a : b;
}

function pickDeletedAt(a: string | null, b: string | null): string | null {
  if (a && b) return a < b ? a : b;
  return a ?? b ?? null;
}

function structuredCloneRecord(r: SyncRecord): SyncRecord {
  return { ...r, field_clock: { ...r.field_clock } };
}
```

**Kiểm tra đồng hồ phía server (kẹp thời gian ở tương lai):**

```ts
// packages/sync-core/src/clamp.ts
import { MAX_DRIFT_MS, parseHlc } from "./hlc";
import type { SyncRecord } from "./types";

/** Trả về lỗi nếu bất kỳ HLC nào lệch quá MAX_DRIFT_MS so với giờ server. */
export function assertClocksSane(rec: SyncRecord, serverNow = Date.now()): void {
  for (const [field, hlc] of Object.entries(rec.field_clock)) {
    if (parseHlc(hlc).wall - serverNow > MAX_DRIFT_MS) {
      throw new Error(`CLOCK_TOO_FAR_AHEAD:${field}`);
    }
  }
}
```

## B4. Phía mobile: tầng dữ liệu

### B4.1 Khởi tạo DB và migration

```ts
// apps/mobile/src/db/client.ts
import * as SQLite from "expo-sqlite";

export const db = SQLite.openDatabaseSync("expense.db");
export type Exec = Pick<SQLite.SQLiteDatabase, "runAsync" | "getFirstAsync" | "getAllAsync">;
```

```ts
// apps/mobile/src/db/migrations.ts
import { db } from "./client";
import { SCHEMA_V1 } from "./schema";

const MIGRATIONS: string[] = [SCHEMA_V1 /*, SCHEMA_V2, ... */];

export async function migrate(): Promise<void> {
  const row = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  let version = row?.user_version ?? 0;
  while (version < MIGRATIONS.length) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      await txn.execAsync(MIGRATIONS[version]);
    });
    version += 1;
    await db.execAsync(`PRAGMA user_version = ${version}`);
  }
}
```

(`SCHEMA_V1` là DDL SQLite ở Phần D3.)

### B4.2 Truy cập bản ghi tổng quát

Tên bảng lấy từ **whitelist**, không bao giờ ghép chuỗi từ dữ liệu bên ngoài.

```ts
// apps/mobile/src/db/records.ts
import { MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "sync-core";
import type { Exec } from "./client";

export const TABLE: Record<EntityName, string> = {
  transaction: "transactions",
  wallet: "wallets",
  category: "categories",
  budget: "budgets",
};

const META_COLUMNS = ["id", "deleted_at", "field_clock", "created_at", "updated_at"] as const;
const columnsOf = (e: EntityName) => [...META_COLUMNS, ...MERGEABLE_FIELDS[e]];

function fromRow(row: Record<string, unknown>): SyncRecord {
  return { ...row, field_clock: JSON.parse(String(row.field_clock ?? "{}")) } as SyncRecord;
}

export async function readRecord(x: Exec, entity: EntityName, id: string): Promise<SyncRecord | null> {
  const row = await x.getFirstAsync<Record<string, unknown>>(
    `SELECT * FROM ${TABLE[entity]} WHERE id = ?`,
    id,
  );
  return row ? fromRow(row) : null;
}

export async function writeRecord(
  x: Exec,
  entity: EntityName,
  rec: SyncRecord,
  serverVersion?: number,
): Promise<void> {
  const cols = columnsOf(entity);
  const values = cols.map((c) =>
    c === "field_clock" ? JSON.stringify(rec.field_clock) : (rec[c] ?? null),
  ) as (string | number | null)[];

  const assignments = cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`);
  if (serverVersion !== undefined) assignments.push("server_version = " + serverVersion);

  await x.runAsync(
    `INSERT INTO ${TABLE[entity]} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
     ON CONFLICT(id) DO UPDATE SET ${assignments.join(", ")}`,
    ...values,
  );
}
```

### B4.3 Ghi dữ liệu: bản ghi + outbox trong một transaction

Outbox lưu **nguyên bản ghi kèm `field_clock`** (state-based). Vì vậy nếu cùng một bản ghi sửa nhiều lần khi offline, ta chỉ cần giữ **op mới nhất** (coalescing), giảm đáng kể lưu lượng.

```ts
// apps/mobile/src/sync/mutate.ts
import { uuidv7 } from "uuidv7";
import { MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "sync-core";
import { db } from "../db/client";
import { readRecord, writeRecord } from "../db/records";
import { clock } from "./clock";
import { syncEngine } from "./engine"; // singleton, xem B6

/**
 * Tạo mới hoặc sửa một bản ghi. Chỉ những trường THỰC SỰ thay đổi mới được gắn HLC mới.
 * Xóa = sửa deleted_at (không có op "delete" riêng).
 */
export async function mutate(
  entity: EntityName,
  patch: Record<string, unknown> & { id?: string },
  opts: { remove?: boolean } = {},
): Promise<string> {
  const id = patch.id ?? uuidv7();
  const nowIso = new Date().toISOString();

  await db.withExclusiveTransactionAsync(async (txn) => {
    const existing = await readRecord(txn, entity, id);
    const ts = clock.tick();

    const next: SyncRecord = existing
      ? { ...existing, field_clock: { ...existing.field_clock } }
      : { id, deleted_at: null, field_clock: {}, created_at: nowIso, updated_at: nowIso };

    for (const f of MERGEABLE_FIELDS[entity]) {
      if (f in patch && patch[f] !== next[f]) {
        next[f] = patch[f];
        next.field_clock[f] = ts;
      }
    }
    if (opts.remove) next.deleted_at = nowIso;
    next.updated_at = nowIso;

    await writeRecord(txn, entity, next);

    // coalescing: xóa op đang chờ cũ của cùng bản ghi rồi thêm op mới
    await txn.runAsync(
      `DELETE FROM outbox WHERE entity = ? AND entity_id = ? AND status = 'pending'`,
      entity, id,
    );
    await txn.runAsync(
      `INSERT INTO outbox (op_id, entity, entity_id, payload, created_at, attempts, status)
       VALUES (?, ?, ?, ?, ?, 0, 'pending')`,
      uuidv7(), entity, id, JSON.stringify(next), Date.now(),
    );
    await txn.runAsync(
      `INSERT INTO sync_state (key, value) VALUES ('hlc', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      clock.snapshot(),
    );
  });

  syncEngine.requestSyncDebounced();
  return id;
}
```

> Lưu ý: nếu một op đang ở trạng thái `sending` mà người dùng sửa lại cùng bản ghi, op mới sẽ nằm cạnh op cũ. Điều đó vẫn đúng vì server merge theo từng trường và op cũ lũy đẳng.

Ví dụ dùng:

```ts
await mutate("transaction", {
  wallet_id: walletId,
  category_id: foodId,
  type: "expense",
  amount_minor: 45000,
  occurred_at: new Date().toISOString(),
  occurred_local_date: toLocalDate(new Date()), // "2026-12-05" theo múi giờ người dùng
  note: "Cà phê",
});
```

## B5. Phía mobile: SyncStore (lớp truy cập dữ liệu của engine)

Engine không biết gì về SQLite. Nó chỉ nói chuyện qua interface `SyncStore`, nên **test được bằng store giả trong bộ nhớ**.

```ts
// apps/mobile/src/sync/types.ts
import type { OutboxOp, PulledChange } from "sync-core";

export interface SyncStore {
  /** Lấy tối đa `limit` op đang chờ, đánh dấu 'sending'. */
  takePendingOps(limit: number): Promise<OutboxOp[]>;
  markApplied(opIds: string[]): Promise<void>;
  markFailed(opId: string, reason: string): Promise<void>;
  /** 'sending' -> 'pending' (sau lỗi mạng hoặc khi app khởi động lại sau crash). */
  releaseSending(): Promise<void>;
  getCursor(): Promise<number>;
  /** Áp dụng thay đổi từ server VÀ cập nhật cursor trong CÙNG một transaction. */
  applyPull(changes: PulledChange[], nextCursor: number): Promise<void>;
}
```

```ts
// apps/mobile/src/sync/sqliteStore.ts
import { mergeRecord, type OutboxOp, type PulledChange } from "sync-core";
import { db } from "../db/client";
import { readRecord, writeRecord } from "../db/records";
import { clock } from "./clock";
import type { SyncStore } from "./types";

export const sqliteStore: SyncStore = {
  async takePendingOps(limit) {
    return db.withExclusiveTransactionAsync(async (txn) => {
      const rows = await txn.getAllAsync<{ op_id: string; entity: string; payload: string }>(
        `SELECT op_id, entity, payload FROM outbox
         WHERE status = 'pending' ORDER BY created_at LIMIT ?`,
        limit,
      );
      for (const r of rows) {
        await txn.runAsync(
          `UPDATE outbox SET status = 'sending', attempts = attempts + 1 WHERE op_id = ?`,
          r.op_id,
        );
      }
      return rows.map((r) => ({
        opId: r.op_id,
        entity: r.entity as OutboxOp["entity"],
        payload: JSON.parse(r.payload),
      }));
    });
  },

  async markApplied(opIds) {
    for (const id of opIds) await db.runAsync(`DELETE FROM outbox WHERE op_id = ?`, id);
  },

  async markFailed(opId, reason) {
    await db.runAsync(
      `UPDATE outbox SET status = 'failed', last_error = ? WHERE op_id = ?`,
      reason, opId,
    );
  },

  async releaseSending() {
    await db.runAsync(`UPDATE outbox SET status = 'pending' WHERE status = 'sending'`);
  },

  async getCursor() {
    const row = await db.getFirstAsync<{ value: string }>(
      `SELECT value FROM sync_state WHERE key = 'cursor'`,
    );
    return row ? Number(row.value) : 0;
  },

  async applyPull(changes: PulledChange[], nextCursor: number) {
    await db.withExclusiveTransactionAsync(async (txn) => {
      for (const ch of changes) {
        // ADR-0008 (Accepted): nhận HLC nguyên tử; lệch >24h -> log, bật cờ tạm dừng push & ghi skipped_from_version, bỏ qua bản ghi đó
        const ok = tryReceiveRecordClocks(clock, ch.record, (drift) => {
          console.warn("Bỏ qua bản ghi lệch HLC >24h khi pull", drift);
        });
        if (!ok) {
          await recordPullClockDriftInTxn(txn, ch.record.server_version, drift.hlc);
          continue;
        }

        const local = await readRecord(txn, ch.entity, ch.record.id);
        const merged = mergeRecord(ch.entity, local, ch.record);
        await writeRecord(txn, ch.entity, merged, ch.record.server_version);
      }
      await txn.runAsync(
        `INSERT INTO sync_state (key, value) VALUES ('cursor', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        String(nextCursor),
      );
      await txn.runAsync(
        `INSERT INTO sync_state (key, value) VALUES ('hlc', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        clock.snapshot(),
      );
    });
  },
};
```

Điểm quan trọng: **dữ liệu và cursor được ghi trong cùng một transaction.** Nếu app chết giữa chừng thì hoặc cả hai được ghi, hoặc không cái nào, và lần pull sau chỉ lặp lại công việc (merge lũy đẳng nên không sao).

## B6. Sync engine

```ts
// apps/mobile/src/sync/engine.ts
import type { PullResponse, PushRequest, PushResponse } from "sync-core";
import type { SyncStore } from "./types";

export interface SyncApi {
  push(req: PushRequest): Promise<PushResponse>;
  pull(params: { since: number; limit: number }): Promise<PullResponse>;
}

export type SyncStatus = "idle" | "syncing" | "offline" | "error";

export class RetryableError extends Error {}

export function backoffDelay(attempt: number, baseMs = 1000, maxMs = 5 * 60_000): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** attempt);
  return Math.random() * ceiling; // "full jitter": tránh cả triệu máy dồn dập cùng lúc
}

interface Deps {
  api: SyncApi;
  store: SyncStore;
  deviceId: string;
  isOnline: () => Promise<boolean>;
  onStatus?: (s: SyncStatus) => void;
  pushBatchSize?: number;
  pullPageSize?: number;
}

export class SyncEngine {
  private running = false;
  private rerun = false;
  private failures = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private debounceTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly d: Deps) {}

  /** Gọi khi khởi động app: khôi phục op bị kẹt ở 'sending' do crash. */
  async init(): Promise<void> {
    await this.d.store.releaseSending();
  }

  requestSyncDebounced(ms = 1500): void {
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => this.requestSync(), ms);
  }

  requestSync(): void {
    if (this.running) {
      this.rerun = true; // đang chạy: chạy thêm một vòng nữa khi xong, không chạy song song
      return;
    }
    void this.run();
  }

  private async run(): Promise<void> {
    this.running = true;
    clearTimeout(this.retryTimer);
    try {
      do {
        this.rerun = false;
        if (!(await this.d.isOnline())) {
          this.d.onStatus?.("offline");
          return;
        }
        this.d.onStatus?.("syncing");
        await this.pushAll();
        await this.pullAll();
        this.failures = 0;
      } while (this.rerun);
      this.d.onStatus?.("idle");
    } catch (err) {
      this.failures += 1;
      await this.d.store.releaseSending();
      if (err instanceof RetryableError) {
        this.d.onStatus?.("offline");
        this.retryTimer = setTimeout(() => this.requestSync(), backoffDelay(this.failures));
      } else {
        this.d.onStatus?.("error"); // lỗi vĩnh viễn (ví dụ 4xx ngoài 401/429): không retry mù quáng
        console.error("[sync] fatal", err);
      }
    } finally {
      this.running = false;
    }
  }

  private async pushAll(): Promise<void> {
    const size = this.d.pushBatchSize ?? 100;
    for (;;) {
      const ops = await this.d.store.takePendingOps(size);
      if (ops.length === 0) return;

      const res = await this.d.api.push({ deviceId: this.d.deviceId, ops }); // throw nếu lỗi mạng

      const applied: string[] = [];
      for (const r of res.results) {
        if (r.status === "applied") applied.push(r.opId);
        else await this.d.store.markFailed(r.opId, r.reason); // server từ chối vĩnh viễn
      }
      await this.d.store.markApplied(applied);

      // op nào không có trong results vẫn ở 'sending' -> trả về 'pending' để vòng sau gửi lại
      await this.d.store.releaseSending();
    }
  }

  private async pullAll(): Promise<void> {
    const limit = this.d.pullPageSize ?? 500;
    for (;;) {
      const since = await this.d.store.getCursor();
      const page = await this.d.api.pull({ since, limit });
      await this.d.store.applyPull(page.changes, page.nextCursor);
      if (!page.hasMore) return;
    }
  }
}
```

**Lớp HTTP: phân loại lỗi để engine biết retry hay không**

```ts
// apps/mobile/src/sync/httpApi.ts
import type { SyncApi } from "./engine";
import { RetryableError } from "./engine";
import { getAccessToken, refreshAccessToken } from "../auth/session";

async function request<T>(path: string, init: RequestInit, retried = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${process.env.EXPO_PUBLIC_API_URL}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${await getAccessToken()}`,
      },
    });
  } catch {
    throw new RetryableError("network"); // mất mạng, DNS, timeout...
  }

  if (res.status === 401 && !retried) {
    await refreshAccessToken();
    return request<T>(path, init, true);
  }
  if (res.status === 429 || res.status >= 500) throw new RetryableError(`http_${res.status}`);
  if (!res.ok) throw new Error(`http_${res.status}`); // 4xx khác: lỗi vĩnh viễn
  return res.json() as Promise<T>;
}

export const httpApi: SyncApi = {
  push: (req) => request("/sync/push", { method: "POST", body: JSON.stringify(req) }),
  pull: ({ since, limit }) => request(`/sync/pull?since=${since}&limit=${limit}`, { method: "GET" }),
};
```

**Khởi tạo và các tác nhân kích hoạt đồng bộ**

```ts
// apps/mobile/src/sync/clock.ts
import { HybridLogicalClock } from "sync-core";
import { getOrCreateDeviceId } from "./device";

// deviceId dùng làm nodeId của HLC; khởi tạo khi app mở (đọc từ SecureStore)
export let clock: HybridLogicalClock;
export async function initClock(savedHlc: string | null) {
  clock = new HybridLogicalClock(await getOrCreateDeviceId());
  clock.restore(savedHlc);
}
```

```ts
// apps/mobile/src/sync/triggers.ts
import NetInfo from "@react-native-community/netinfo";
import { AppState } from "react-native";
import { syncEngine } from "./engine.instance";

export function startSyncTriggers(): () => void {
  const unsubNet = NetInfo.addEventListener((s) => {
    if (s.isConnected && s.isInternetReachable !== false) syncEngine.requestSync();
  });
  const appSub = AppState.addEventListener("change", (state) => {
    if (state === "active") syncEngine.requestSync();
  });
  const interval = setInterval(() => syncEngine.requestSync(), 5 * 60_000);

  syncEngine.requestSync(); // đồng bộ ngay khi mở app

  return () => {
    unsubNet();
    appSub.remove();
    clearInterval(interval);
  };
}
```

> iOS hạn chế nghiêm ngặt tác vụ nền (`expo-background-fetch` / `expo-task-manager` không đảm bảo giờ chạy). Đừng dựa vào nó làm đường đồng bộ chính; chỉ coi là phần thưởng thêm.

## B7. Phía server

### B7.1 Vấn đề "commit lệch thứ tự" và cách giải

Nếu dùng một `SEQUENCE` Postgres chung, giao dịch có version 101 có thể commit **sau** giao dịch có version 102. Client đã pull tới 102 sẽ **bỏ lỡ vĩnh viễn** bản 101.

**Giải pháp sạch:** version **theo từng user**, cấp từ một hàng counter có khóa. `UPDATE ... SET last_version = last_version + 1` giữ khóa hàng đến khi commit, nên các push của cùng một user được tuần tự hóa và **thứ tự version = thứ tự commit**. Push của user khác nhau vẫn chạy song song. Vì mỗi user chỉ vài thiết bị, chi phí tuần tự hóa này không đáng kể.

### B7.2 Push

```ts
// apps/api/src/sync/sync.service.ts
import { Injectable } from "@nestjs/common";
import {
  assertClocksSane, mergeRecord,
  type PushRequest, type PushResponse, type PushResultItem,
} from "sync-core";
import { recordSchemas } from "sync-core/schemas";
import { PrismaService } from "../prisma/prisma.service";
import { EntityRepo } from "./entity.repo";

@Injectable()
export class SyncService {
  constructor(private readonly prisma: PrismaService, private readonly repo: EntityRepo) {}

  async push(userId: string, req: PushRequest): Promise<PushResponse> {
    const results: PushResultItem[] = [];

    await this.prisma.$transaction(async (tx) => {
      // 1) Khóa counter của user. Từ đây đến COMMIT, push khác của cùng user phải chờ.
      await tx.$executeRaw`
        INSERT INTO user_sync_counters (user_id, last_version)
        VALUES (${userId}::uuid, 0) ON CONFLICT (user_id) DO NOTHING`;
      const [{ last_version }] = await tx.$queryRaw<{ last_version: bigint }[]>`
        SELECT last_version FROM user_sync_counters
        WHERE user_id = ${userId}::uuid FOR UPDATE`;
      let version = Number(last_version);

      for (const op of req.ops) {
        // 2) Idempotency: op đã xử lý thì trả kết quả cũ
        const done = await tx.processedOp.findUnique({
          where: { userId_opId: { userId, opId: op.opId } },
        });
        if (done) {
          results.push(done.result as PushResultItem);
          continue;
        }

        let result: PushResultItem;
        try {
          // 3) Validate hình dạng dữ liệu
          const parsed = recordSchemas[op.entity].parse(op.payload);
          assertClocksSane(parsed);

          // 4) Kiểm tra quyền sở hữu các khóa ngoại (chống IDOR)
          await this.repo.assertReferencesBelongToUser(tx, userId, op.entity, parsed);

          // 5) Merge theo từng trường với bản ghi hiện có trên server
          const local = await this.repo.find(tx, op.entity, userId, parsed.id);
          const merged = mergeRecord(op.entity, local, parsed);

          // 6) Ghi + cấp version mới
          version += 1;
          await this.repo.upsert(tx, op.entity, userId, merged, version);
          result = { opId: op.opId, status: "applied", serverVersion: version };
        } catch (e) {
          result = { opId: op.opId, status: "rejected", reason: String((e as Error).message) };
        }

        await tx.processedOp.create({ data: { userId, opId: op.opId, result: result as object } });
        results.push(result);
      }

      await tx.$executeRaw`
        UPDATE user_sync_counters SET last_version = ${version}
        WHERE user_id = ${userId}::uuid`;

      await tx.device.updateMany({
        where: { id: req.deviceId, userId },
        data: { lastSeenAt: new Date() },
      });
    });

    return { results };
  }
}
```

> Lưu ý: nếu validate lỗi một op thì chỉ op đó `rejected`, các op khác trong lô vẫn được áp dụng. Với lỗi DB bất ngờ, cả transaction rollback và client sẽ gửi lại cả lô nhờ idempotency.

Schema Zod dùng chung:

```ts
// packages/sync-core/src/schemas.ts
import { z } from "zod";

const hlc = z.string().regex(/^\d{15}-[0-9a-f]{4}-.+$/);
const base = {
  id: z.string().uuid(),
  deleted_at: z.string().datetime().nullable(),
  field_clock: z.record(z.string(), hlc),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
};

export const transactionSchema = z.object({
  ...base,
  wallet_id: z.string().uuid(),
  to_wallet_id: z.string().uuid().nullable().optional(),
  category_id: z.string().uuid().nullable().optional(),
  type: z.enum(["income", "expense", "transfer"]),
  amount_minor: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  occurred_at: z.string().datetime(),
  occurred_local_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  note: z.string().max(500).nullable().optional(),
}).refine((t) => (t.type === "transfer") === (t.to_wallet_id != null), {
  message: "to_wallet_id chỉ dùng (và bắt buộc) với type=transfer",
});

export const recordSchemas = {
  transaction: transactionSchema,
  wallet: z.object({ ...base, name: z.string().min(1).max(60), currency: z.string().length(3),
    opening_balance_minor: z.number().int(), archived: z.boolean() }),
  category: z.object({ ...base, name: z.string().min(1).max(60), type: z.enum(["income", "expense"]),
    icon: z.string().nullable().optional(), color: z.string().nullable().optional(),
    parent_id: z.string().uuid().nullable().optional() }),
  budget: z.object({ ...base, category_id: z.string().uuid(), period: z.string().regex(/^\d{4}-\d{2}$/),
    limit_minor: z.number().int().positive() }),
} as const;
```

### B7.3 Pull

Vì version là duy nhất **trong phạm vi mỗi user** trên toàn bộ các bảng, mỗi version tương ứng đúng một bản ghi, nên phân trang không bao giờ cắt đôi một "lô".

```ts
// apps/api/src/sync/sync.service.ts (tiếp)
async pull(userId: string, since: number, limit: number): Promise<PullResponse> {
  const rows = await this.prisma.$queryRaw<
    { entity: EntityName; record: Record<string, unknown>; server_version: bigint }[]
  >`
    SELECT * FROM (
      SELECT 'transaction' AS entity, to_jsonb(t) AS record, t.server_version FROM transactions t
        WHERE t.user_id = ${userId}::uuid AND t.server_version > ${since}
      UNION ALL
      SELECT 'wallet', to_jsonb(w), w.server_version FROM wallets w
        WHERE w.user_id = ${userId}::uuid AND w.server_version > ${since}
      UNION ALL
      SELECT 'category', to_jsonb(c), c.server_version FROM categories c
        WHERE c.user_id = ${userId}::uuid AND c.server_version > ${since}
      UNION ALL
      SELECT 'budget', to_jsonb(b), b.server_version FROM budgets b
        WHERE b.user_id = ${userId}::uuid AND b.server_version > ${since}
    ) x
    ORDER BY server_version
    LIMIT ${limit + 1}`;

  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  const changes = page.map((r) => {
    const { user_id: _omit, ...record } = r.record; // không lộ user_id ra client
    return { entity: r.entity, record: { ...record, server_version: Number(r.server_version) } };
  });

  return {
    changes: changes as PullResponse["changes"],
    nextCursor: page.length ? Number(page[page.length - 1].server_version) : since,
    hasMore,
  };
}
```

### B7.4 Dọn tombstone và thiết bị lâu không đồng bộ

- Mỗi thiết bị báo `last_pulled_version` lên server (gửi kèm lúc pull).
- Tombstone (`deleted_at IS NOT NULL`) có `server_version < MIN(last_pulled_version)` của mọi thiết bị **còn hoạt động**, và đã quá 90 ngày, thì xóa vật lý được.
- Thiết bị im lặng quá 90 ngày bị coi là "hết hạn": lần sau mở app, server trả mã `FULL_RESYNC_REQUIRED` để client xóa DB local và kéo lại từ đầu.
- Dọn `processed_ops` cũ hơn 30 ngày (client không bao giờ gửi lại op già như vậy).

## B8. Kiểm thử sync engine

### Property-based test cho hàm merge

```ts
// packages/sync-core/test/merge.property.test.ts (rút gọn minh họa)
import fc from "fast-check";
import { describe, it, expect } from "vitest";
import { mergeRecord } from "../src/merge";
import { ENTITY_NAMES, MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "../src/types";

const hlcArb = fc
  .tuple(fc.integer({ min: 1, max: 1e6 }), fc.integer({ min: 0, max: 5 }), fc.constantFrom("a", "b", "c"))
  .map(([w, c, n]) => `${String(w).padStart(15, "0")}-${c.toString(16).padStart(4, "0")}-${n}`);

const isoArb = fc.constantFrom(
  "2026-01-01T00:00:00.000Z",
  "2026-01-15T12:00:00.000Z",
  "2026-02-01T00:00:00.000Z",
);

// Sinh giá trị tất định theo HLC và đầy đủ trường meta (created_at, updated_at, deleted_at, field_clock)
function recordArbFor(entity: EntityName): fc.Arbitrary<SyncRecord> {
  const fields = MERGEABLE_FIELDS[entity];
  const clockShape = Object.fromEntries(fields.map((f) => [f, hlcArb])) as Record<string, fc.Arbitrary<string>>;
  return fc
    .record({
      created_at: isoArb,
      updated_at: isoArb,
      deleted_at: fc.option(isoArb, { nil: null }),
      field_clock: fc.record(clockShape),
    })
    .map((meta) => {
      const rec: SyncRecord = { id: "11111111-1111-1111-1111-111111111111", ...meta };
      for (const f of fields) rec[f] = deterministicFieldValue(entity, f, meta.field_clock[f]);
      return rec;
    });
}

describe("mergeRecord", () => {
  for (const entity of ENTITY_NAMES) {
    const arb = recordArbFor(entity);
    it(`${entity}: giao hoán`, () =>
      fc.assert(fc.property(arb, arb, (a, b) => {
        expect(mergeRecord(entity, a, b)).toEqual(mergeRecord(entity, b, a));
      })));

    it(`${entity}: lũy đẳng`, () =>
      fc.assert(fc.property(arb, (a) => {
        expect(mergeRecord(entity, a, a)).toEqual(a);
      })));

    it(`${entity}: kết hợp`, () =>
      fc.assert(fc.property(arb, arb, arb, (a, b, c) => {
        const l = mergeRecord(entity, mergeRecord(entity, a, b), c);
        const r = mergeRecord(entity, a, mergeRecord(entity, b, c));
        expect(l).toEqual(r);
      })));
  }
});
```

> Hai bản ghi có cùng HLC nhưng khác giá trị không xảy ra trong thực tế vì `nodeId` nằm trong HLC; vì vậy generator phải suy diễn giá trị từng trường tất định từ HLC của chính trường đó và bao gồm đầy đủ `created_at`, `updated_at`, `deleted_at`, `field_clock`.

### Kịch bản mô phỏng nhiều thiết bị (không cần mạng thật)

Dựng `FakeServer` trong bộ nhớ (dùng chính `mergeRecord`) và hai `FakeStore`. Các kịch bản bắt buộc:

| # | Kịch bản | Kỳ vọng |
|---|---|---|
| 1 | A và B offline, cùng sửa một giao dịch ở **hai trường khác nhau** | Cả hai trường được giữ ở mọi thiết bị |
| 2 | A và B sửa **cùng một trường** | HLC lớn hơn thắng, mọi thiết bị hội tụ |
| 3 | Mạng đứt sau khi server đã áp dụng, trước khi client nhận phản hồi | Client gửi lại cùng `op_id`, không tạo bản ghi trùng |
| 4 | A xóa, B sửa | Bản ghi bị xóa ở mọi thiết bị |
| 5 | Đồng hồ máy B chậm 3 giờ | Hành vi vẫn hợp lý và hội tụ |
| 6 | Đồng hồ máy B nhanh 3 ngày | Server từ chối với `CLOCK_TOO_FAR_AHEAD` |
| 7 | App chết giữa lúc `sending` | Sau `init()`, op quay về `pending` và được gửi lại |
| 8 | Hai push đồng thời của cùng một user | Version tăng theo thứ tự commit, pull không sót |
| 9 | Thiết bị mới đăng nhập | Pull từ 0 qua nhiều trang, đủ dữ liệu |
| 10 | Hai thiết bị offline tạo chuỗi danh mục 3 cấp (`A <- B <- C`) hoặc chu trình (`A <-> B`), hoặc nhận `pull` thiếu thứ tự (con đến trang trước cha) | Không ghi đè dữ liệu lưu; chuẩn hóa lúc đọc (`resolveEffectiveCategoryParents` trong `ADR-0003`) tất định, lũy đẳng, hội tụ về cây tối đa 2 cấp và tự khôi phục quan hệ khi cha về đủ |
| 11 | Xóa ví không có giao dịch ở máy A, máy B (offline) thêm giao dịch vào ví đó | Tombstone ví được giữ nguyên (không tự sống lại), server chấp nhận FK của ví thuộc user đó dù đã xóa mềm, giao dịch vẫn hiển thị và tính vào thống kê, màn số dư ví cảnh báo ví đã xóa có giao dịch để user chuyển ví (`ADR-0007 (Proposed)`) |

```ts
// ví dụ kịch bản 1 (rút gọn)
it("hai thiết bị sửa hai trường khác nhau thì giữ cả hai", async () => {
  const server = new FakeServer();
  const a = new FakeDevice("A", server);
  const b = new FakeDevice("B", server);

  const id = await a.create({ amount_minor: 1000, note: "x" });
  await a.sync(); await b.sync();                  // cả hai đã có bản ghi

  a.goOffline(); b.goOffline();
  await a.edit(id, { note: "cà phê" });
  await b.edit(id, { amount_minor: 2500 });
  a.goOnline(); b.goOnline();

  await a.sync(); await b.sync(); await a.sync();  // vài vòng để hội tụ
  expect(a.get(id)).toMatchObject({ note: "cà phê", amount_minor: 2500 });
  expect(b.get(id)).toEqual(a.get(id));
});
```

## B9. Danh sách lỗi sync kinh điển (đối chiếu trước khi nộp project)

- [ ] Ghi dữ liệu và ghi outbox **không** cùng transaction
- [ ] UI gọi API trực tiếp thay vì đọc SQLite
- [ ] Dùng auto-increment id hoặc `Date.now()` làm id
- [ ] Dùng timestamp client làm cursor pull
- [ ] Không có idempotency key, push lại tạo trùng
- [ ] Cursor và dữ liệu pull **không** cập nhật trong cùng transaction
- [ ] Hard delete, thiết bị khác không biết bản ghi đã bị xóa
- [ ] Lưu số dư ví bằng cách cộng / trừ dần
- [ ] Float cho tiền
- [ ] Nhóm báo cáo theo UTC thay vì ngày địa phương
- [ ] Tin `user_id` do client gửi lên
- [ ] Retry không backoff, hoặc retry mãi lỗi 4xx
- [ ] Hai sync chạy song song
- [ ] Không có đường thoát "đồng bộ lại toàn bộ"

---

# PHẦN C. CẤU TRÚC THƯ MỤC

## C1. Monorepo (pnpm workspaces)

```
expense-tracker/
├─ package.json
├─ pnpm-workspace.yaml
├─ tsconfig.base.json
├─ docker-compose.yml                 # postgres + redis cho dev
├─ .github/
│  └─ workflows/
│     ├─ ci.yml                       # lint + typecheck + test (core, api, mobile)
│     └─ deploy-api.yml
├─ docs/
│  ├─ architecture.md                 # sơ đồ + bảng đánh đổi (Phần A)
│  ├─ sync-protocol.md                # đặc tả push/pull, quy tắc xung đột
│  └─ erd.md
│
├─ packages/
│  └─ sync-core/                      # LOGIC DÙNG CHUNG mobile + backend
│     ├─ package.json
│     ├─ src/
│     │  ├─ hlc.ts
│     │  ├─ merge.ts
│     │  ├─ clamp.ts
│     │  ├─ types.ts
│     │  ├─ schemas.ts                # Zod
│     │  └─ index.ts
│     └─ test/
│        ├─ hlc.test.ts
│        ├─ merge.test.ts
│        └─ merge.property.test.ts
│
├─ apps/
│  ├─ api/                            # NestJS
│  │  ├─ package.json
│  │  ├─ Dockerfile
│  │  ├─ prisma/
│  │  │  ├─ schema.prisma
│  │  │  └─ migrations/
│  │  ├─ src/
│  │  │  ├─ main.ts
│  │  │  ├─ app.module.ts
│  │  │  ├─ config/                   # env, validation (zod)
│  │  │  ├─ prisma/
│  │  │  │  ├─ prisma.module.ts
│  │  │  │  └─ prisma.service.ts
│  │  │  ├─ common/
│  │  │  │  ├─ guards/jwt-auth.guard.ts
│  │  │  │  ├─ decorators/current-user.decorator.ts
│  │  │  │  ├─ filters/http-exception.filter.ts
│  │  │  │  └─ interceptors/logging.interceptor.ts
│  │  │  ├─ auth/
│  │  │  │  ├─ auth.module.ts
│  │  │  │  ├─ auth.controller.ts
│  │  │  │  ├─ auth.service.ts        # register/login/refresh rotation
│  │  │  │  ├─ token.service.ts
│  │  │  │  └─ dto/
│  │  │  ├─ users/
│  │  │  ├─ devices/                  # đăng ký push token, last_seen
│  │  │  ├─ sync/
│  │  │  │  ├─ sync.module.ts
│  │  │  │  ├─ sync.controller.ts     # POST /sync/push, GET /sync/pull
│  │  │  │  ├─ sync.service.ts
│  │  │  │  ├─ entity.repo.ts         # find/upsert/assertReferences theo entity
│  │  │  │  └─ tombstone.cron.ts      # dọn tombstone, processed_ops
│  │  │  ├─ reports/                  # (tùy chọn) báo cáo phía server
│  │  │  └─ notifications/            # Expo push
│  │  └─ test/
│  │     ├─ sync.push.int-spec.ts     # Testcontainers + Postgres thật
│  │     ├─ sync.pull.int-spec.ts
│  │     ├─ sync.concurrency.int-spec.ts
│  │     ├─ health.e2e-spec.ts        # supertest HTTP thật (Cổng Giai đoạn 3)
│  │     └─ auth.e2e-spec.ts
│  │
│  └─ mobile/                         # Expo (Expo Router)
│     ├─ package.json
│     ├─ app.config.ts
│     ├─ eas.json
│     ├─ app/                         # ROUTES (mỏng, chỉ ghép UI)
│     │  ├─ _layout.tsx               # khởi tạo DB, clock, sync triggers
│     │  ├─ (auth)/
│     │  │  ├─ login.tsx
│     │  │  └─ register.tsx
│     │  └─ (tabs)/
│     │     ├─ _layout.tsx
│     │     ├─ index.tsx              # tổng quan + số dư
│     │     ├─ transactions.tsx
│     │     ├─ stats.tsx
│     │     ├─ budgets.tsx
│     │     └─ settings.tsx           # đồng bộ lại toàn bộ, khóa app, xuất CSV
│     ├─ src/
│     │  ├─ db/                       # TẦNG DỮ LIỆU: chỉ chỗ này biết SQLite
│     │  │  ├─ client.ts
│     │  │  ├─ schema.ts              # DDL SQLite (SCHEMA_V1...)
│     │  │  ├─ migrations.ts
│     │  │  ├─ records.ts             # readRecord/writeRecord tổng quát
│     │  │  └─ queries/               # truy vấn đọc (Phần E)
│     │  │     ├─ balances.ts
│     │  │     ├─ stats.ts
│     │  │     └─ budgets.ts
│     │  ├─ sync/                     # SYNC ENGINE
│     │  │  ├─ engine.ts
│     │  │  ├─ engine.instance.ts
│     │  │  ├─ sqliteStore.ts
│     │  │  ├─ httpApi.ts
│     │  │  ├─ mutate.ts
│     │  │  ├─ clock.ts
│     │  │  ├─ device.ts
│     │  │  ├─ triggers.ts
│     │  │  └─ types.ts
│     │  ├─ domain/                   # LOGIC NGHIỆP VỤ (thuần, dễ test)
│     │  │  ├─ money.ts               # format VND, parse input -> số nguyên
│     │  │  ├─ dates.ts               # toLocalDate, ranges theo tháng
│     │  │  └─ budget-rules.ts
│     │  ├─ features/                 # THEO TÍNH NĂNG
│     │  │  ├─ transactions/
│     │  │  │  ├─ components/
│     │  │  │  ├─ hooks/useTransactions.ts   # truy vấn + subscribe thay đổi
│     │  │  │  └─ actions.ts                 # addTransaction... -> mutate()
│     │  │  ├─ wallets/
│     │  │  ├─ categories/
│     │  │  ├─ budgets/
│     │  │  └─ stats/
│     │  │     └─ components/Charts/
│     │  ├─ auth/
│     │  │  ├─ session.ts             # SecureStore: access/refresh token
│     │  │  └─ biometric.ts
│     │  ├─ ui/                       # design system: Button, Card, Sheet...
│     │  ├─ store/                    # Zustand (state UI, trạng thái sync)
│     │  └─ lib/                      # logger, constants
│     └─ __tests__/
│        ├─ sync.engine.test.ts       # FakeStore + FakeServer (B8)
│        ├─ sync.scenarios.test.ts
│        ├─ money.test.ts
│        └─ queries.test.ts           # SQLite in-memory (better-sqlite3)
```

## C2. Quy tắc phụ thuộc (dependency rule)

```
app/ (routes) ──► features ──► domain
                     │            ▲
                     ├────────────┘
                     ▼
                  db/queries   sync/mutate ──► db/records
                                   │
                                   ▼
                              sync-core (thuần, không biết React Native lẫn NestJS)
```

- `domain/` và `sync-core/` là **hàm thuần**: không import React Native, không import DB. Dễ test nhất, và là nơi logic quan trọng nhất sống.
- Chỉ `db/` được phép chạm vào SQLite. Chỉ `sync/` được phép chạm vào mạng.
- `features/` không gọi `fetch`. Muốn thay đổi dữ liệu thì đi qua `mutate()`.
- `app/` chỉ ghép màn hình, không chứa logic nghiệp vụ.

## C3. Cấu hình gốc

```yaml
# pnpm-workspace.yaml
packages:
  - "apps/*"
  - "packages/*"
```

```jsonc
// package.json (gốc)
{
  "private": true,
  "scripts": {
    "dev:api": "pnpm --filter api start:dev",
    "dev:mobile": "pnpm --filter mobile start",
    "test": "pnpm -r test",
    "lint": "pnpm -r lint",
    "typecheck": "pnpm -r typecheck"
  }
}
```

```yaml
# docker-compose.yml
services:
  db:
    image: postgres:16
    environment: { POSTGRES_PASSWORD: dev, POSTGRES_DB: expense }
    ports: ["5432:5432"]
    volumes: [pgdata:/var/lib/postgresql/data]
  redis:
    image: redis:7
    ports: ["6379:6379"]
volumes:
  pgdata:
```

> Metro (bundler của React Native) cần cấu hình thêm để nhận package nội bộ trong monorepo (`watchFolders`, `nodeModulesPaths` trong `metro.config.js`). Với Expo SDK mới, monorepo thường được hỗ trợ sẵn; hãy kiểm tra tài liệu Expo về monorepo cho phiên bản bạn dùng.

## C4. Gói thư viện đề xuất

| Khu vực | Thư viện |
|---|---|
| Mobile | `expo`, `expo-router`, `expo-sqlite`, `expo-secure-store`, `expo-local-authentication`, `expo-notifications`, `@react-native-community/netinfo`, `zustand`, `uuidv7`, `react-native-get-random-values`, `victory-native` hoặc `react-native-gifted-charts`, `date-fns` / `date-fns-tz` |
| Backend | `@nestjs/*`, `prisma` (hoặc `drizzle-orm`), `zod`, `argon2`, `@nestjs/jwt`, `@nestjs/throttler`, `ioredis`, `pino` |
| Test | `vitest`, `fast-check`, `jest-expo` (hoặc vitest), `@testcontainers/postgresql`, `supertest`, Maestro (E2E) |
| Chất lượng | `eslint`, `prettier`, `husky`, `lint-staged` |

---

# PHẦN D. ERD VÀ DDL ĐẦY ĐỦ

## D1. Sơ đồ ERD (Mermaid)

> Xem được trên GitHub, VS Code (extension Markdown Preview Mermaid), hoặc dán vào https://mermaid.live

```mermaid
erDiagram
    USERS ||--o{ DEVICES : "sở hữu"
    USERS ||--o{ REFRESH_TOKENS : "có"
    USERS ||--|| USER_SYNC_COUNTERS : "có"
    USERS ||--o{ PROCESSED_OPS : "có"
    USERS ||--o{ WALLETS : "sở hữu"
    USERS ||--o{ CATEGORIES : "sở hữu"
    USERS ||--o{ TRANSACTIONS : "sở hữu"
    USERS ||--o{ BUDGETS : "đặt"

    WALLETS ||--o{ TRANSACTIONS : "ví nguồn (wallet_id)"
    WALLETS ||--o{ TRANSACTIONS : "ví đích (to_wallet_id)"
    CATEGORIES ||--o{ TRANSACTIONS : "phân loại"
    CATEGORIES ||--o{ BUDGETS : "giới hạn"
    CATEGORIES ||--o{ CATEGORIES : "cha - con"

    USERS {
        uuid id PK
        citext email UK
        text password_hash
        text timezone
        timestamptz created_at
    }
    DEVICES {
        uuid id PK
        uuid user_id FK
        text platform
        text push_token
        bigint last_pulled_version
        timestamptz last_seen_at
    }
    REFRESH_TOKENS {
        uuid id PK
        uuid user_id FK
        uuid family_id
        text token_hash UK
        timestamptz expires_at
        timestamptz revoked_at
        uuid replaced_by
    }
    USER_SYNC_COUNTERS {
        uuid user_id PK
        bigint last_version
    }
    PROCESSED_OPS {
        uuid user_id PK
        uuid op_id PK
        jsonb result
        timestamptz created_at
    }
    WALLETS {
        uuid id PK
        uuid user_id FK
        text name
        char3 currency
        bigint opening_balance_minor
        boolean archived
        jsonb field_clock
        timestamptz deleted_at
        bigint server_version
    }
    CATEGORIES {
        uuid id PK
        uuid user_id FK
        uuid parent_id FK
        text name
        text type
        text icon
        text color
        jsonb field_clock
        timestamptz deleted_at
        bigint server_version
    }
    TRANSACTIONS {
        uuid id PK
        uuid user_id FK
        uuid wallet_id FK
        uuid to_wallet_id FK
        uuid category_id FK
        text type
        bigint amount_minor
        timestamptz occurred_at
        date occurred_local_date
        text note
        jsonb field_clock
        timestamptz deleted_at
        bigint server_version
    }
    BUDGETS {
        uuid id PK
        uuid user_id FK
        uuid category_id FK
        text period
        bigint limit_minor
        jsonb field_clock
        timestamptz deleted_at
        bigint server_version
    }
```

## D2. DDL PostgreSQL (server)

```sql
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid()

-- ───────── Tài khoản ─────────
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  password_hash text   NOT NULL,
  timezone      text   NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE devices (
  id                   uuid NOT NULL,                     -- do client sinh (deviceId)
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform             text NOT NULL CHECK (platform IN ('ios','android')),
  push_token           text,
  last_pulled_version  bigint NOT NULL DEFAULT 0,
  last_seen_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, id)
);
CREATE INDEX devices_user_idx ON devices(user_id);

CREATE TABLE refresh_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id    uuid NOT NULL,               -- cả "họ" token bị thu hồi khi phát hiện tái sử dụng
  token_hash   text NOT NULL UNIQUE,        -- chỉ lưu hash, không lưu token thô
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  replaced_by  uuid REFERENCES refresh_tokens(id)
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens(user_id, family_id);

-- ───────── Hạ tầng sync ─────────
CREATE TABLE user_sync_counters (
  user_id      uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_version bigint NOT NULL DEFAULT 0
);

CREATE TABLE processed_ops (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  op_id      uuid NOT NULL,
  result     jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
CREATE INDEX processed_ops_created_idx ON processed_ops(created_at);  -- để dọn định kỳ

-- ───────── Dữ liệu nghiệp vụ ─────────
-- Lưu ý: Dùng khóa chính/khóa ngoại tổ hợp (user_id, id) theo ADR-0010 (Proposed)
-- để cô lập tenant khi dùng seed UUID v5 tất định và chống IDOR ở tầng DB.
-- categories.parent_id KHÔNG đặt FK cứng theo ADR-0009 (Proposed); chuẩn hóa lúc đọc ở client.
CREATE TABLE wallets (
  id                     uuid NOT NULL,                             -- UUID v7 (hoặc seed UUID v5)
  user_id                uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                   text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  currency               char(3) NOT NULL,
  opening_balance_minor  bigint NOT NULL DEFAULT 0,
  archived               boolean NOT NULL DEFAULT false,
  field_clock            jsonb NOT NULL DEFAULT '{}',
  created_at             timestamptz NOT NULL,
  updated_at             timestamptz NOT NULL,
  deleted_at             timestamptz,
  server_version         bigint NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX wallets_sync_idx ON wallets(user_id, server_version);

CREATE TABLE categories (
  id             uuid NOT NULL,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_id      uuid,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  type           text NOT NULL CHECK (type IN ('income','expense')),
  icon           text,
  color          text,
  field_clock    jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  deleted_at     timestamptz,
  server_version bigint NOT NULL,
  PRIMARY KEY (user_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX categories_sync_idx ON categories(user_id, server_version);

CREATE TABLE transactions (
  id                   uuid NOT NULL,
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wallet_id            uuid NOT NULL,
  to_wallet_id         uuid,
  category_id          uuid,
  type                 text NOT NULL CHECK (type IN ('income','expense','transfer')),
  amount_minor         bigint NOT NULL CHECK (amount_minor > 0),
  occurred_at          timestamptz NOT NULL,
  occurred_local_date  date NOT NULL,               -- ngày theo múi giờ lúc tạo, dùng để nhóm báo cáo
  note                 text CHECK (char_length(note) <= 500),
  field_clock          jsonb NOT NULL DEFAULT '{}',
  created_at           timestamptz NOT NULL,
  updated_at           timestamptz NOT NULL,
  deleted_at           timestamptz,
  server_version       bigint NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id, wallet_id) REFERENCES wallets(user_id, id),
  FOREIGN KEY (user_id, to_wallet_id) REFERENCES wallets(user_id, id),
  FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id),
  CONSTRAINT transfer_shape CHECK (
    (type = 'transfer' AND to_wallet_id IS NOT NULL AND to_wallet_id <> wallet_id AND category_id IS NULL)
    OR (type <> 'transfer' AND to_wallet_id IS NULL)
  )
);
CREATE INDEX transactions_sync_idx   ON transactions(user_id, server_version);
CREATE INDEX transactions_wallet_idx ON transactions(user_id, wallet_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX transactions_cat_idx    ON transactions(user_id, category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX transactions_date_idx   ON transactions(user_id, occurred_local_date) WHERE deleted_at IS NULL;

CREATE TABLE budgets (
  id             uuid NOT NULL,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id    uuid NOT NULL,
  period         text NOT NULL CHECK (period ~ '^\d{4}-\d{2}$'),      -- '2026-12'
  limit_minor    bigint NOT NULL CHECK (limit_minor > 0),
  field_clock    jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL,
  updated_at     timestamptz NOT NULL,
  deleted_at     timestamptz,
  server_version bigint NOT NULL,
  PRIMARY KEY (user_id, id),
  FOREIGN KEY (user_id, category_id) REFERENCES categories(user_id, id)
);
CREATE INDEX budgets_sync_idx ON budgets(user_id, server_version);
-- mỗi (user, danh mục, tháng) chỉ có một ngân sách đang sống
CREATE UNIQUE INDEX budgets_unique_live
  ON budgets(user_id, category_id, period) WHERE deleted_at IS NULL;
```

> Các khóa ngoại trong DB server **không** có `ON DELETE CASCADE` ở bảng nghiệp vụ vì ta dùng soft delete. Thứ tự đến của op từ client có thể không theo thứ tự phụ thuộc (giao dịch đến trước ví). Nếu gặp vấn đề, hãy sắp xếp op trong lô theo thứ tự `wallet, category, budget, transaction` ở server trước khi áp dụng, hoặc đặt FK ở trạng thái `DEFERRABLE INITIALLY DEFERRED`.

Row Level Security (lớp phòng thủ thứ hai, tùy chọn):

```sql
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY tx_isolation ON transactions
  USING (user_id = current_setting('app.user_id')::uuid);
-- ứng dụng chạy: SELECT set_config('app.user_id', '<uuid từ token>', true) trong mỗi transaction
```

## D3. DDL SQLite (client)

```ts
// apps/mobile/src/db/schema.ts
export const SCHEMA_V1 = /* sql */ `
PRAGMA foreign_keys = ON;

CREATE TABLE wallets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  opening_balance_minor INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('income','expense')),
  icon TEXT,
  color TEXT,
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  wallet_id TEXT NOT NULL,
  to_wallet_id TEXT,
  category_id TEXT,
  type TEXT NOT NULL CHECK (type IN ('income','expense','transfer')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  occurred_at TEXT NOT NULL,
  occurred_local_date TEXT NOT NULL,         -- 'YYYY-MM-DD'
  note TEXT,
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);
-- Lưu ý: KHÔNG đặt FOREIGN KEY ở client cho wallet_id/category_id vì thứ tự áp dụng thay đổi
-- khi pull không đảm bảo (giao dịch có thể đến trước ví). Toàn vẹn tham chiếu do server bảo đảm.

CREATE INDEX tx_wallet_date ON transactions(wallet_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX tx_cat_date    ON transactions(category_id, occurred_local_date) WHERE deleted_at IS NULL;
CREATE INDEX tx_date        ON transactions(occurred_local_date) WHERE deleted_at IS NULL;

CREATE TABLE budgets (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL,
  period TEXT NOT NULL,                       -- '2026-12'
  limit_minor INTEGER NOT NULL CHECK (limit_minor > 0),
  field_clock TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  server_version INTEGER
);
CREATE INDEX budget_period ON budgets(period) WHERE deleted_at IS NULL;

-- ───── Chỉ có ở client ─────
CREATE TABLE outbox (
  op_id      TEXT PRIMARY KEY,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL,
  payload    TEXT NOT NULL,                   -- JSON toàn bộ bản ghi (kèm field_clock)
  created_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','failed')),
  last_error TEXT
);
CREATE INDEX outbox_status ON outbox(status, created_at);
CREATE INDEX outbox_entity ON outbox(entity, entity_id);

CREATE TABLE sync_state (
  key   TEXT PRIMARY KEY,                      -- 'cursor', 'hlc', ...
  value TEXT NOT NULL
);
`;
```

## D4. Bản đồ quan hệ tóm tắt

| Quan hệ | Loại | Ghi chú |
|---|---|---|
| users → wallets / categories / transactions / budgets | 1 - N | Cách ly dữ liệu theo `user_id` |
| wallets → transactions (`wallet_id`) | 1 - N | Ví nguồn (hoặc ví của giao dịch thu/chi) |
| wallets → transactions (`to_wallet_id`) | 1 - N | Chỉ với `type = transfer` |
| categories → transactions | 1 - N | Transfer thì `category_id` rỗng |
| categories → categories (`parent_id`) | tự tham chiếu | Danh mục cha - con |
| categories → budgets | 1 - N | Duy nhất theo (user, category, period) khi còn sống |
| users → devices | 1 - N | Theo dõi `last_pulled_version` để dọn tombstone |
| users → user_sync_counters | 1 - 1 | Cấp `server_version` theo thứ tự commit |
| users → processed_ops | 1 - N | Idempotency |

---

# PHẦN E. TRUY VẤN THỐNG KÊ

Quy ước chung cho mọi truy vấn: chỉ tính bản ghi `deleted_at IS NULL`; **thu / chi** dùng `type IN ('income','expense')`, **không** tính `transfer`; nhóm theo `occurred_local_date`; tiền là số nguyên `*_minor`. Tham số kiểu `:name` là tham số bind.

> SQLite trong expo-sqlite hỗ trợ window function (3.25+) và recursive CTE. Dưới đây là phiên bản SQLite; phiên bản PostgreSQL cho báo cáo phía server ở E9.

## E1. Số dư từng ví

Số dư = số dư đầu kỳ + thu − chi − chuyển đi + chuyển đến.

```sql
SELECT
  w.id,
  w.name,
  w.opening_balance_minor
  + COALESCE(SUM(CASE
      WHEN t.type = 'income'   AND t.wallet_id    = w.id THEN  t.amount_minor
      WHEN t.type = 'expense'  AND t.wallet_id    = w.id THEN -t.amount_minor
      WHEN t.type = 'transfer' AND t.wallet_id    = w.id THEN -t.amount_minor
      WHEN t.type = 'transfer' AND t.to_wallet_id = w.id THEN  t.amount_minor
      ELSE 0
    END), 0) AS balance_minor
FROM wallets w
LEFT JOIN transactions t
  ON t.deleted_at IS NULL
 AND (t.wallet_id = w.id OR t.to_wallet_id = w.id)
WHERE w.deleted_at IS NULL AND w.archived = 0
GROUP BY w.id, w.name, w.opening_balance_minor
ORDER BY w.name;
```

Tổng tài sản = tổng cột `balance_minor` (chỉ cộng ví cùng loại tiền tệ).

## E2. Tổng quan một tháng (thu, chi, còn lại)

```sql
SELECT
  COALESCE(SUM(CASE WHEN type = 'income'  THEN amount_minor END), 0) AS income_minor,
  COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor END), 0) AS expense_minor,
  COALESCE(SUM(CASE WHEN type = 'income'  THEN amount_minor END), 0)
  - COALESCE(SUM(CASE WHEN type = 'expense' THEN amount_minor END), 0) AS net_minor
FROM transactions
WHERE deleted_at IS NULL
  AND type IN ('income', 'expense')
  AND occurred_local_date >= :month_start      -- '2026-12-01'
  AND occurred_local_date <  :next_month_start -- '2027-01-01'
```

> Dùng khoảng `>=` / `<` thay vì `substr(...) = '2026-12'` để SQLite dùng được index `tx_date`.

## E3. Thu / chi theo từng tháng trong năm (biểu đồ cột)

```sql
SELECT
  substr(occurred_local_date, 1, 7) AS month,        -- '2026-01' ... '2026-12'
  SUM(CASE WHEN type = 'income'  THEN amount_minor ELSE 0 END) AS income_minor,
  SUM(CASE WHEN type = 'expense' THEN amount_minor ELSE 0 END) AS expense_minor
FROM transactions
WHERE deleted_at IS NULL
  AND type IN ('income', 'expense')
  AND occurred_local_date >= :year_start           -- '2026-01-01'
  AND occurred_local_date <  :next_year_start      -- '2027-01-01'
GROUP BY month
ORDER BY month;
```

Phía UI cần **điền các tháng không có dữ liệu bằng 0** (hoặc dùng truy vấn E5 với CTE sinh tháng).

## E4. Chi theo danh mục kèm phần trăm (biểu đồ tròn)

```sql
WITH per_cat AS (
  SELECT category_id, SUM(amount_minor) AS total_minor
  FROM transactions
  WHERE deleted_at IS NULL
    AND type = 'expense'
    AND occurred_local_date >= :from AND occurred_local_date < :to
  GROUP BY category_id
)
SELECT
  COALESCE(c.name, 'Chưa phân loại')                       AS category_name,
  c.color                                                  AS color,
  p.total_minor                                            AS total_minor,
  ROUND(100.0 * p.total_minor / SUM(p.total_minor) OVER (), 1) AS percent
FROM per_cat p
LEFT JOIN categories c ON c.id = p.category_id
ORDER BY p.total_minor DESC;
```

**Gộp danh mục con vào danh mục cha** (biểu đồ cấp 1):

```sql
SELECT
  COALESCE(parent.name, child.name, 'Chưa phân loại') AS category_name,
  SUM(t.amount_minor) AS total_minor
FROM transactions t
LEFT JOIN categories child  ON child.id  = t.category_id
LEFT JOIN categories parent ON parent.id = child.parent_id
WHERE t.deleted_at IS NULL AND t.type = 'expense'
  AND t.occurred_local_date >= :from AND t.occurred_local_date < :to
GROUP BY COALESCE(parent.id, child.id)
ORDER BY total_minor DESC;
```

## E5. Chi tiêu theo ngày trong 30 ngày gần nhất (đường xu hướng, điền ngày trống)

```sql
WITH RECURSIVE days(d) AS (
  SELECT date(:from)
  UNION ALL
  SELECT date(d, '+1 day') FROM days WHERE d < date(:to)
)
SELECT
  days.d AS day,
  COALESCE(SUM(t.amount_minor), 0) AS expense_minor
FROM days
LEFT JOIN transactions t
  ON t.occurred_local_date = days.d
 AND t.type = 'expense'
 AND t.deleted_at IS NULL
GROUP BY days.d
ORDER BY days.d;
```

Trung bình tích lũy (7 ngày) để làm mượt đường:

```sql
SELECT day, expense_minor,
       AVG(expense_minor) OVER (ORDER BY day ROWS BETWEEN 6 PRECEDING AND CURRENT ROW) AS avg7_minor
FROM ( /* truy vấn E5 ở trên */ );
```

## E6. Tiến độ ngân sách

```sql
SELECT
  b.id,
  c.name                                  AS category_name,
  b.limit_minor,
  COALESCE(SUM(t.amount_minor), 0)        AS spent_minor,
  b.limit_minor - COALESCE(SUM(t.amount_minor), 0) AS remaining_minor,
  ROUND(100.0 * COALESCE(SUM(t.amount_minor), 0) / b.limit_minor, 1) AS percent_used,
  CASE
    WHEN COALESCE(SUM(t.amount_minor), 0) >= b.limit_minor        THEN 'over'
    WHEN COALESCE(SUM(t.amount_minor), 0) >= 0.8 * b.limit_minor  THEN 'warning'
    ELSE 'ok'
  END AS status
FROM budgets b
JOIN categories c ON c.id = b.category_id
LEFT JOIN transactions t
  ON t.category_id = b.category_id
 AND t.type = 'expense'
 AND t.deleted_at IS NULL
 AND t.occurred_local_date >= :month_start
 AND t.occurred_local_date <  :next_month_start
WHERE b.deleted_at IS NULL AND b.period = :period   -- '2026-12'
GROUP BY b.id, c.name, b.limit_minor
ORDER BY percent_used DESC;
```

Nếu ngân sách của danh mục cha phải gồm cả chi tiêu của danh mục con, đổi điều kiện join giao dịch thành:
`t.category_id IN (SELECT id FROM categories WHERE id = b.category_id OR parent_id = b.category_id)`.

## E7. So sánh tháng này với tháng trước theo danh mục

```sql
SELECT
  COALESCE(c.name, 'Chưa phân loại') AS category_name,
  SUM(CASE WHEN t.occurred_local_date >= :cur_start  AND t.occurred_local_date < :cur_end  THEN t.amount_minor ELSE 0 END) AS current_minor,
  SUM(CASE WHEN t.occurred_local_date >= :prev_start AND t.occurred_local_date < :prev_end THEN t.amount_minor ELSE 0 END) AS previous_minor
FROM transactions t
LEFT JOIN categories c ON c.id = t.category_id
WHERE t.deleted_at IS NULL
  AND t.type = 'expense'
  AND t.occurred_local_date >= :prev_start AND t.occurred_local_date < :cur_end
GROUP BY t.category_id
ORDER BY current_minor DESC;
```

Phần trăm thay đổi tính ở tầng `domain/` (tránh chia cho 0 khi `previous_minor = 0`).

## E8. Các truy vấn phụ trợ

**Top 5 khoản chi lớn nhất trong khoảng thời gian**

```sql
SELECT t.id, t.occurred_local_date, t.amount_minor, t.note,
       COALESCE(c.name, 'Chưa phân loại') AS category_name
FROM transactions t
LEFT JOIN categories c ON c.id = t.category_id
WHERE t.deleted_at IS NULL AND t.type = 'expense'
  AND t.occurred_local_date >= :from AND t.occurred_local_date < :to
ORDER BY t.amount_minor DESC
LIMIT 5;
```

**Danh sách giao dịch có phân trang theo cursor** (không dùng OFFSET vì chậm và dễ nhảy dòng khi dữ liệu đổi):

```sql
SELECT t.*, c.name AS category_name, w.name AS wallet_name
FROM transactions t
LEFT JOIN categories c ON c.id = t.category_id
JOIN wallets w ON w.id = t.wallet_id
WHERE t.deleted_at IS NULL
  AND (t.occurred_local_date, t.id) < (:cursor_date, :cursor_id)   -- row value comparison
ORDER BY t.occurred_local_date DESC, t.id DESC
LIMIT 30;
```

**Tìm kiếm theo ghi chú**

```sql
SELECT * FROM transactions
WHERE deleted_at IS NULL AND note LIKE '%' || :keyword || '%'
ORDER BY occurred_local_date DESC LIMIT 50;
```
(Dữ liệu lớn thì dùng FTS5 của SQLite.)

**Chi tiêu trung bình mỗi ngày và dự báo cuối tháng**

```sql
SELECT
  SUM(amount_minor) AS spent_so_far_minor,
  SUM(amount_minor) * 1.0 / :days_elapsed AS avg_per_day_minor,
  CAST(SUM(amount_minor) * 1.0 / :days_elapsed * :days_in_month AS INTEGER) AS projected_minor
FROM transactions
WHERE deleted_at IS NULL AND type = 'expense'
  AND occurred_local_date >= :month_start AND occurred_local_date < :next_month_start;
```

**Phát hiện dữ liệu mồ côi sau khi sync** (kiểm tra sức khỏe, hữu ích khi debug):

```sql
SELECT t.id FROM transactions t
LEFT JOIN wallets w ON w.id = t.wallet_id
WHERE t.deleted_at IS NULL AND (w.id IS NULL OR w.deleted_at IS NOT NULL);
```

**Số op chờ gửi và op lỗi** (hiển thị trạng thái đồng bộ trong Settings)

```sql
SELECT status, COUNT(*) AS n FROM outbox GROUP BY status;
```

## E9. Phiên bản PostgreSQL (báo cáo phía server)

Khi cần tính ở server, vẫn nên dùng cột `occurred_local_date`. Nếu bắt buộc quy đổi từ `timestamptz`, phải chỉ rõ múi giờ của người dùng:

```sql
-- Chi theo tháng, quy đổi theo múi giờ người dùng
SELECT date_trunc('month', t.occurred_at AT TIME ZONE u.timezone) AS month,
       SUM(t.amount_minor) AS expense_minor
FROM transactions t
JOIN users u ON u.id = t.user_id
WHERE t.user_id = $1 AND t.deleted_at IS NULL AND t.type = 'expense'
GROUP BY 1
ORDER BY 1;
```

Nếu dữ liệu lớn, tạo bảng tổng hợp cập nhật định kỳ:

```sql
CREATE MATERIALIZED VIEW monthly_summary AS
SELECT user_id,
       to_char(occurred_local_date, 'YYYY-MM') AS month,
       type,
       category_id,
       SUM(amount_minor) AS total_minor,
       COUNT(*) AS n
FROM transactions
WHERE deleted_at IS NULL AND type IN ('income','expense')
GROUP BY user_id, month, type, category_id;

CREATE UNIQUE INDEX ON monthly_summary(user_id, month, type, category_id);
-- REFRESH MATERIALIZED VIEW CONCURRENTLY monthly_summary;  (chạy theo lịch)
```

## E10. Dùng truy vấn trong React Native

```ts
// apps/mobile/src/db/queries/stats.ts
import { db } from "../client";

export interface CategorySlice {
  category_name: string;
  color: string | null;
  total_minor: number;
  percent: number;
}

export function expenseByCategory(from: string, to: string): Promise<CategorySlice[]> {
  return db.getAllAsync<CategorySlice>(
    `WITH per_cat AS (
       SELECT category_id, SUM(amount_minor) AS total_minor
       FROM transactions
       WHERE deleted_at IS NULL AND type = 'expense'
         AND occurred_local_date >= ? AND occurred_local_date < ?
       GROUP BY category_id)
     SELECT COALESCE(c.name, 'Chưa phân loại') AS category_name, c.color AS color,
            p.total_minor AS total_minor,
            ROUND(100.0 * p.total_minor / SUM(p.total_minor) OVER (), 1) AS percent
     FROM per_cat p LEFT JOIN categories c ON c.id = p.category_id
     ORDER BY p.total_minor DESC`,
    from, to,
  );
}
```

```ts
// apps/mobile/src/features/stats/hooks/useExpenseByCategory.ts
import { useEffect, useState } from "react";
import { addDatabaseChangeListener } from "expo-sqlite";
import { expenseByCategory, type CategorySlice } from "../../../db/queries/stats";

/** Tự tải lại khi bảng transactions đổi (do người dùng nhập hoặc do sync kéo về). */
export function useExpenseByCategory(from: string, to: string) {
  const [data, setData] = useState<CategorySlice[]>([]);

  useEffect(() => {
    let alive = true;
    const load = () => expenseByCategory(from, to).then((r) => alive && setData(r));
    load();
    const sub = addDatabaseChangeListener((e) => {
      if (e.tableName === "transactions" || e.tableName === "categories") load();
    });
    return () => { alive = false; sub.remove(); };
  }, [from, to]);

  return data;
}
```

**Kiểm thử truy vấn:** chạy cùng các câu SQL trên SQLite in-memory (`better-sqlite3`) trong Node, nạp dữ liệu mẫu có chủ đích (giao dịch lúc 23:30 ngày cuối tháng, transfer, bản ghi đã xóa, danh mục cha - con) rồi so với kết quả tính tay.

---

# PHẦN F. CHECKLIST VÀ CÁCH TRÌNH BÀY VỚI NHÀ TUYỂN DỤNG

## F1. Checklist hoàn thiện project

**Chức năng**
- [ ] Ghi thu / chi / chuyển ví, sửa, xóa, hoàn toàn offline
- [ ] Số dư ví đúng sau mọi chuỗi thao tác (kể cả sync nhiều thiết bị)
- [ ] Ngân sách + cảnh báo 80% / vượt 100%
- [ ] Thống kê: tháng, danh mục, xu hướng
- [ ] Đăng nhập, đăng xuất, đa thiết bị
- [ ] Nút "Đồng bộ lại toàn bộ"; chỉ báo trạng thái đồng bộ (đã đồng bộ / đang chờ / lỗi)
- [ ] Xuất CSV và xóa tài khoản

**Kỹ thuật**
- [ ] Monorepo với `sync-core` dùng chung
- [ ] Unit + property-based test cho merge; kịch bản mô phỏng nhiều thiết bị (9 kịch bản ở B8)
- [ ] Integration test backend với Postgres thật
- [ ] CI chạy lint, typecheck, test cho cả 3 package
- [ ] Trả đủ nợ kiểm chứng trong `docs/verification-debt.md` trước Cổng Giai đoạn 4 (smoke test UI + `expo-sqlite` thật trên Android Emulator bằng Maestro trong CI)
- [ ] Deploy backend, build app bằng EAS, có link tải hoặc APK demo
- [ ] Sentry cho cả app và server

**Tài liệu**
- [ ] README: mô tả bài toán, ảnh chụp màn hình, cách chạy
- [ ] `docs/architecture.md`: sơ đồ (A2) + bảng đánh đổi (A11)
- [ ] `docs/sync-protocol.md`: push / pull, quy tắc xung đột, cách xử lý commit lệch thứ tự
- [ ] Mục **"Những vấn đề khó tôi đã gặp"**: commit lệch thứ tự, đồng hồ lệch, push trùng, múi giờ

## F2. Video demo nên quay

1. Tắt mạng trên máy A, thêm vài giao dịch (cho thấy app vẫn mượt, có chỉ báo "đang chờ đồng bộ")
2. Trên máy B (cũng offline), sửa **cùng một giao dịch ở trường khác**
3. Bật mạng cả hai, cho thấy hai máy **hội tụ** về cùng một kết quả, số dư khớp nhau
4. (Điểm cộng) Cho thấy log phía server: op được áp dụng, op trùng bị bỏ qua nhờ idempotency

## F3. Cách kể trong phỏng vấn

Đừng liệt kê tính năng. Hãy kể **bài toán và quyết định**:

- *"Hai thiết bị offline cùng sửa một giao dịch thì sao?"* → LWW cấp trường với HLC, vì sao không chọn CRDT, đánh đổi là gì.
- *"Mạng đứt giữa chừng khi gửi thì sao?"* → outbox + `op_id` idempotent + cursor và dữ liệu cập nhật cùng transaction.
- *"Tại sao không dùng timestamp làm cursor?"* → đồng hồ lệch; và vấn đề commit lệch thứ tự của sequence chung, giải bằng version theo user có khóa hàng.
- *"Số dư lưu thế nào?"* → tính ra từ giao dịch, vì sao không cộng / trừ dần.
- *"Tiền lưu kiểu gì?"* → số nguyên đơn vị nhỏ nhất, vì sao không float.
- *"Nhóm báo cáo theo ngày thế nào?"* → `occurred_local_date`, ví dụ giao dịch 23:30 ngày 31/12.
- *"Nếu có 1 triệu user?"* → sharding theo `user_id` (dữ liệu vốn đã cô lập theo user), read replica cho báo cáo, đổi counter sang Redis / bảng phân vùng nếu cần, queue cho push notification.

Câu trả lời cho "tại sao bạn làm vậy" quan trọng hơn bản thân dòng code.

---

*Hết tài liệu.*
