# Kiến trúc Hệ thống (Architecture Overview)

## 1. Tổng quan luồng dữ liệu & Ranh giới gói

```mermaid
flowchart LR
  subgraph Mobile["apps/mobile (React Native + expo-sqlite)"]
    UI["Screens & Modals (app/(tabs)/*)"]
    Mutate["mutate() / mutateBatch()"]
    SQLite[("SQLite (WAL + outbox + sync_state)")]
    Queries["Queries (useDbQuery reactive)"]
    Engine["SyncEngine (pushAll -> pullAll)"]
    Secure["SecureStore (device_id, JWT, RT)"]
  end

  subgraph Core["packages/sync-core (Pure TS)"]
    HLC["HybridLogicalClock & tryReceiveRecordClocks"]
    Merge["mergeRecord (per-field LWW + tombstone)"]
    Schemas["Zod recordSchemas & MAX_DRIFT_MS"]
    CatTree["resolveEffectiveCategoryParents"]
  end

  subgraph Backend["apps/api (NestJS + Prisma)"]
    Throttler["RedisThrottlerStorage (fail-open + 10s log throttle)"]
    Auth["AuthService (Argon2id + RT Rotation)"]
    Sync["SyncService (FOR UPDATE + processed_ops)"]
    PG[("PostgreSQL 16 (Composite (user_id, id))")]
    Redis[("Redis 7")]
  end

  UI --> Mutate --> SQLite
  Mutate --> MutateEvents["emitDbChanges()"] --> Queries --> UI
  Engine <--> SQLite
  Engine <-->|"HTTPS JSON (Single-flight Refresh)"| Throttler
  Throttler --> Redis
  Throttler --> Auth
  Throttler --> Sync
  Auth --> PG
  Sync --> PG
  Mutate -.-> Core
  Engine -.-> Core
  Queries -.-> CatTree
  Sync -.-> Core
```

### Quy tắc phụ thuộc giữa các gói

- `packages/sync-core` không phụ thuộc React Native, Expo hay NestJS; chỉ dùng TypeScript thuần và `zod`. Cả client (`apps/mobile`) và server (`apps/api`) nhập trực tiếp từ `sync-core` để **thuật toán `mergeRecord`, `HybridLogicalClock`, validation `recordSchemas` và chuẩn hóa cây danh mục không bao giờ lệch nhau**.
- `apps/mobile` tách biệt lớp giao diện (`app/`), lớp hành động domain (`src/features/*/actions.ts`, `src/domain/*`), lớp truy cập SQLite qua interface `DbClient`/`DbExecutor` (`src/db/*`), và máy trạng thái đồng bộ (`src/sync/*`). Nhờ lớp `DbClient` tối giản, toàn bộ logic nghiệp vụ, migration, outbox và chaos fuzzer chạy trực tiếp trong Jest bằng `node:sqlite` mà không cần emulator, đồng thời APK release vẫn chạy trên `expo-sqlite` native (và được kiểm chứng bằng Maestro trên Android Emulator).

---

## 2. Thiết kế Dữ liệu & Tính bất biến tài chính

| Quy tắc                                                                   | Lý do kỹ thuật                                                                                                                                                                            | Tài liệu tham chiếu                                                                                                        |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **Tiền tệ bằng số nguyên (`amount_minor`)**                               | Tránh sai số dấu phẩy động IEEE-754 khi cộng trừ hàng nghìn giao dịch (`0.1 + 0.2 !== 0.3`).                                                                                              | [`docs/system-design.md`](system-design.md), [`money.ts`](../apps/mobile/src/domain/money.ts)                              |
| **Lưu cả `occurred_at` (UTC ISO) & `occurred_local_date` (`YYYY-MM-DD`)** | Báo cáo theo tháng/ngày bám đúng múi giờ nơi người dùng chi tiêu (tránh giao dịch 23:30 UTC+7 bị nhảy sang ngày/tháng sau khi quy đổi UTC).                                               | [`queries.test.ts`](../apps/mobile/__tests__/queries.test.ts)                                                              |
| **Khóa chính tổ hợp `(user_id, id)` trên PostgreSQL**                     | Cho phép nhiều tài khoản cùng đồng bộ bộ seed mặc định có ID tất định UUID v5 (`ADR-0006`) mà không đụng khóa chính liên người dùng.                                                      | [`ADR-0010`](adr/0010-postgres-composite-tenant-keys.md)                                                                   |
| **Không xóa ví, chỉ lưu trữ (`archived = true/false`)**                   | Xóa ví khi máy khác đang offline thêm giao dịch dễ gây mồ côi khóa ngoại hoặc xung đột hồi sinh; `archived` là trường LWW có thể đảo ngược và vẫn bảo toàn tổng tài sản nếu số dư khác 0. | [`ADR-0007`](adr/0007-deleted-wallet-concurrent-transaction.md)                                                            |
| **Không FK cho `categories.parent_id` ở Postgres**                        | Cho phép batch đồng bộ gửi danh mục con trước danh mục cha mà không bị lỗi thứ tự FK; bất biến 2 cấp được chuẩn hóa tất định tại thời điểm đọc.                                           | [`ADR-0009`](adr/0009-postgres-category-parent-no-fk.md), [`ADR-0003`](adr/0003-category-hierarchy-and-deletion-policy.md) |

---

## 3. Bảo mật & Khả năng phục hồi

1. **Xác thực (`AuthService` & `session.ts`):**
   - Mật khẩu băm bằng **Argon2id**. Refresh token chỉ lưu bản băm **SHA-256** trong bảng `refresh_tokens` theo `family_id`.
   - **Rotation + Reuse Detection (`ADR-0012`):** Mỗi lần `/auth/refresh` xoay `RT1 -> RT2`, thu hồi `RT1`. Nếu `RT1` bị phát lại, server thu hồi toàn bộ họ `family_id` và trả `401 REFRESH_TOKEN_REUSED`.
   - **Client Single-flight & Crash-safe Token Write:** Nhiều API 401 đồng thời chỉ kích hoạt **1** lời gọi `/auth/refresh` (`refreshSingleFlight`). `saveTokens()` ghi bền `RT2` xuống `SecureStore` **trước** `AT2` và RAM cache. Nếu vẫn mất gói trả về hoặc bị OS kill làm revoke family, client giữ nguyên 100% SQLite + `outbox`, chuyển `syncStatus` sang `"auth_required"` (`"cần đăng nhập"`), và khi user đăng nhập lại **cùng tài khoản** sẽ đi thẳng không hỏi Merge/Discard để đẩy tiếp các op đang chờ.
2. **Cách ly người dùng & Onboarding Offline (`ADR-0006`):**
   - Khi vừa mở app offline, app seed ví/danh mục mặc định UUID v5 (`origin: "seed"`), chưa bật `has_user_mutations`.
   - Khi đăng nhập/đăng ký, `evaluateLoginDataPolicy` phân nhánh tự động: (a) cùng `owner_user_id` -> đồng bộ tiếp; (b) khác `owner_user_id` -> dọn sạch dữ liệu cũ; (c) chưa có mutation -> xóa seed nháp và pull sạch; (d) có mutation và server rỗng -> Adopt cả seed UUID v5 vào `outbox` (đứng trước giao dịch trỏ vào chúng) rồi đẩy; (e) cả 2 bên đều có dữ liệu -> hiện hộp thoại Gộp hoặc Xóa local.
3. **Rate Limiter & Bảo vệ Proxy (`ADR-0011`, `ADR-0015`):**
   - `TRUST_PROXY_HOPS` cấu hình đúng số hop proxy của nền tảng (`1` trên `*.onrender.com`, `2` nếu qua Cloudflare proxy) để Express trích IP thật từ phải sang trái, chống client tự giả mạo header `X-Forwarded-For`; song song `LoginAccountThrottlerGuard` giới hạn tối đa `5` lần `/auth/login` mỗi phút theo tài khoản (kể cả khi tấn công từ nhiều IP).
   - Khi có `REDIS_URL`, `RedisThrottlerStorage` chạy Lua atomic increment trên Redis kèm **fail-open có kiểm soát** (`ADR-0011`, throttle log cảnh báo 1 lần / 10s). Khi triển khai 1 instance không Redis (`ADR-0015`), fallback sang `BoundedMemoryThrottlerStorage` (`maxKeys = 10_000`) và `/health` trả `redis: "disabled"`.
4. **Giám sát lỗi không rò rỉ dữ liệu nhạy cảm (`telemetry-scrub.ts`):**
   - Backend dùng `@sentry/nestjs` (`dataCollection` tắt toàn bộ `userInfo`, `cookies`, `httpHeaders`, `httpBodies: []`, `urlQueryParams`, chỉ báo lỗi 5xx/unhandled qua `SentryExceptionFilter`).
   - Mobile dùng `@sentry/react-native` (`sendDefaultPii: false`, `attachScreenshot: false`, `attachViewHierarchy: false`). Cả hai đều chạy `scrubTelemetryEvent` & `scrubTelemetryBreadcrumb` loại bỏ mật khẩu, JWT/refresh token, email, IP, ghi chú và toàn bộ số tiền trước khi gửi.
5. **Phát hành Production không Root & Sao lưu mã hóa (`age`):**
   - Backend chạy bằng user `node` (`UID 1000`) trong multi-stage `apps/api/Dockerfile`, dùng `DIRECT_DATABASE_URL` (unpooled) cho `prisma migrate deploy` và `DATABASE_URL` (pooled) lúc chạy.
   - Mobile build production Android (`.apk` / `.aab`) qua `apps/mobile/eas.json` với keystore do EAS quản lý, bắt buộc `https://` qua `resolveApiBaseUrl`, tắt hoàn toàn `EXPO_E2E_CLEARTEXT`.
   - Backup định kỳ mã hóa stream `pg_dump | age` trước khi tạo artifact và được diễn tập khôi phục tự động mỗi lần chạy CI.

---

## 4. Kim tự tháp kiểm thử (Testing Pyramid)

| Tầng                                           | Phạm vi & Công cụ                                                                                                                                                                                          | Lệnh / Vị trí                                                                                                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Property-based (`sync-core`)**            | `fast-check`: giao hoán, kết hợp, lũy đẳng của `mergeRecord`, chuẩn hóa HLC, hoán vị & lũy đẳng cây danh mục 2 cấp                                                                                         | `pnpm --filter sync-core test` ([`packages/sync-core/test`](../packages/sync-core/test))                                                                                   |
| **2. Domain & SQLite (`mobile`)**              | Jest + `node:sqlite`: schema, queries tháng/múi giờ/ngân sách, outbox coalescing, single-flight auth, `auth_required` recovery                                                                             | [`apps/mobile/__tests__`](../apps/mobile/__tests__)                                                                                                                        |
| **3. Backend Integration & Mutations (`api`)** | Vitest + Postgres 16 + Redis 7 thật: push idempotency, partial rejection, lock `FOR UPDATE` (`pg_sleep`), concurrent multi-device `SyncEngine`, auth reuse detection                                       | `pnpm --filter api test` ([`apps/api/test`](../apps/api/test))                                                                                                             |
| **4. 11 Scenarios & Chaos/Fuzz (`mobile`)**    | Đủ 11 kịch bản hội tụ đa thiết bị + fuzzer PRNG 3 thiết bị mất mạng ngẫu nhiên sau commit & lệch giờ ±18h (5 seed cố định mọi PR + 50 seed nightly CI)                                                     | [`multi-device-scenarios.test.ts`](../apps/mobile/__tests__/multi-device-scenarios.test.ts), [`sync-chaos-fuzz.test.ts`](../apps/mobile/__tests__/sync-chaos-fuzz.test.ts) |
| **5. End-to-End thiết bị thật (`VD-01..03`)**  | Headless Android Emulator (KVM) + APK release (`expo-sqlite`) + **Maestro** + NestJS/Postgres sống qua `adb reverse`: offline CRUD, cold restart, register sync, live push từ Thiết bị B, ghi UI song song | [`apps/mobile/.maestro`](../apps/mobile/.maestro), [`.github/workflows/ci.yml`](../.github/workflows/ci.yml)                                                               |
