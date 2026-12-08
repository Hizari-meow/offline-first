# Expense Tracker — Offline-First Personal Finance

Ứng dụng quản lý chi tiêu cá nhân kiến trúc **offline-first** chạy trên di động (**React Native / Expo 58 + `expo-sqlite`**) đồng bộ hai chiều với backend (**NestJS 12 + Prisma 6 + PostgreSQL 16**, tùy chọn **Redis 7**), dùng chung lõi đồng bộ thuần TypeScript (`packages/sync-core`) trên toàn monorepo.

Mọi thao tác ghi đều chạy cục bộ vào SQLite trước (phản hồi tức thì ngay cả khi mất mạng hoàn toàn) và tự động hội tụ giữa nhiều thiết bị khi kết nối lại.

---

## Kiến trúc tổng quan & Đánh đổi

```mermaid
flowchart LR
  subgraph Mobile["apps/mobile (Expo 58 + expo-sqlite + @sentry/react-native)"]
    UI["Screens (Tabs / Modals / PIN Gate / Privacy Curtain)"]
    Mutate["mutate() -> SQLite WAL + outbox"]
    Engine["SyncEngine (pushAll -> pullAll, 65s cold-start timeout)"]
    Secure["SecureStore (device_id, JWT/RT, PIN lockout)"]
  end

  subgraph Core["packages/sync-core (Pure TypeScript + Zod)"]
    HLC["HLC & tryReceiveRecordClocks"]
    Merge["mergeRecord (per-field LWW + delete-wins)"]
    Trees["resolveEffectiveCategoryParents & resolveEffectiveLiveBudgets"]
    Scrub["scrubTelemetryEvent (PII & financial scrubber)"]
  end

  subgraph API["apps/api (NestJS 12 Docker USER node + @sentry/nestjs)"]
    Throttle["Rate Limit: Per-IP (TRUST_PROXY_HOPS) + Per-Account Login"]
    Store["Redis 7 (nếu REDIS_URL) hoặc BoundedMemoryThrottlerStorage"]
    Sync["Auth (Argon2id m=19456) & Sync (FOR UPDATE + processed_ops)"]
    PG[("PostgreSQL 16 / Neon (Pooled runtime + directUrl migrate)")]
  end

  UI --> Mutate --> Engine
  Engine <-->|"HTTPS (EAS production) + Single-flight Refresh"| Throttle
  Throttle --> Store
  Throttle --> Sync --> PG
  Mutate -.-> Core
  Engine -.-> Core
  Sync -.-> Core
  Engine -.->|"No PII / No Screenshot"| Scrub
  Sync -.->|"No PII / No Amounts"| Scrub
```

| Quyết định kiến trúc                 | Lựa chọn                                                                                          | Đánh đổi chấp nhận                                                                    | ADR                                                                                                                                                                                                       |
| :----------------------------------- | :------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Giải quyết xung đột**              | Per-field LWW dùng Hybrid Logical Clock + delete-wins                                             | Hai máy sửa cùng một trường giữ bản HLC lớn hơn thay vì lịch sử phiên bản CRDT        | [ADR-0004](docs/adr/0004-sqlite-schema-field-clock-and-outbox.md)                                                                                                                                         |
| **Thứ tự đồng bộ theo user**         | Khóa hàng `user_sync_counters FOR UPDATE` theo từng user                                          | Tuần tự hóa các batch push của **cùng một user** để tránh hở version trên `BIGSERIAL` | [ADR-0010](docs/adr/0010-postgres-composite-tenant-keys.md)                                                                                                                                               |
| **Không xóa ví & Cây 2 cấp lúc đọc** | Ví dùng `archived`; danh mục & ngân sách trùng `(category_id, period)` chuẩn hóa lúc đọc          | Tránh lỗi khóa ngoại khi đồng bộ lệch lô và loại bỏ sentinel tombstone                | [ADR-0003](docs/adr/0003-category-hierarchy-and-deletion-policy.md), [ADR-0007](docs/adr/0007-deleted-wallet-concurrent-transaction.md), [ADR-0013](docs/adr/0013-read-time-live-budget-deduplication.md) |
| **Deploy `$0/tháng` 1 instance**     | Render Free API + Neon Free Postgres + `REDIS_URL` tùy chọn (In-Memory fallback `maxKeys=10_000`) | Render Free ngủ sau 15 phút (cold start ~43–60s); rate limit reset khi khởi động lại  | [ADR-0015](docs/adr/0015-single-instance-optional-redis-in-memory-throttler.md)                                                                                                                           |

---

## Điểm nhấn kỹ thuật (Hard Problems Solved)

1. **Per-field LWW với Hybrid Logical Clock (HLC) & Delete-Wins Tombstones:**
   - Hai thiết bị sửa hai trường khác nhau của cùng giao dịch khi offline (`amount_minor` vs `note`) hội tụ giữ cả hai, không ghi đè mất dữ liệu ([`merge.ts`](packages/sync-core/src/merge.ts)).
   - Xóa mềm (`deleted_at`) luôn thắng mọi chỉnh sửa đến sau hoặc song song để tránh hồi sinh bản ghi.
2. **Per-user Monotonic Cursor không hở lỗ trống dưới ghi đồng thời:**
   - Thay vì `BIGSERIAL` toàn cục, server cấp `server_version` riêng từng user bằng `SELECT ... FOR UPDATE` trên `user_sync_counters` ([`sync.service.ts`](apps/api/src/sync/sync.service.ts)), kèm `processed_ops(user_id, op_id)` để retry idempotent khi đứt mạng sau commit.
3. **Chuẩn hóa cây danh mục 2 cấp & ngân sách trùng tại thời điểm đọc (`ADR-0003` §3, `ADR-0013`):**
   - `resolveEffectiveCategoryParents` cắt cạnh lệch `type`, phá chu trình (`argmin(id)`), nén độ sâu > 2 về gốc mà không sửa ngầm `parent_id` thô ([`categories.ts`](packages/sync-core/src/categories.ts)).
   - `resolveEffectiveLiveBudgets` khử trùng ngân sách sống cùng `(category_id, period)` bằng `id` nhỏ nhất theo từ điển mà không tạo tombstone giả ([`budgets.ts`](packages/sync-core/src/budgets.ts)).
4. **Chống lệch đồng hồ đa tầng (`ADR-0008`) & Bảo vệ auth:**
   - Server từ chối op tương lai `> +24h`; client phát hiện bản ghi lệch `> +24h` khi pull sẽ tạm dừng push (giữ nguyên `outbox`), lưu `skipped_from_version`, và tự kéo bù khi đồng hồ bình thường.
   - `TRUST_PROXY_HOPS` chống giả mạo header `X-Forwarded-For`, kết hợp `LoginAccountThrottlerGuard` (tối đa `5` lần/phút theo tài khoản) và Strict Refresh Token Rotation (`ADR-0012`).
5. **Model-Based Chaos/Fuzz Testing (bắt 2 lỗi thực tế `FUZZ_SEED=201293`, `185403`) & Gitleaks CI:**
   - Fuzzer 3 thiết bị SQLite với rớt mạng sau commit và lệch giờ ±18h giúp khóa cố định 2 regression seed trong [`sync-chaos-fuzz.test.ts`](apps/mobile/__tests__/sync-chaos-fuzz.test.ts).
   - CI quét bí mật toàn bộ lịch sử Git + working tree bằng **Gitleaks**, diễn tập sao lưu/khôi phục mã hóa `age`, và smoke test container Docker production không phải root (`USER node`).
6. **Kiểm chứng trên Android Emulator thật (`VD-01..03`) trong CI:**
   - GitHub Actions chạy Android Emulator (KVM) cài APK release (`expo-sqlite` thật) + **Maestro** + NestJS API & PostgreSQL sống: offline CRUD + cold restart, đăng ký & đồng bộ, live pull từ Thiết bị B, biểu đồ 12 tháng, xuất CSV an toàn, App Lock PIN, và `DELETE /me`.

---

## Giới hạn hiện tại (Known Limitations)

- **Không build phân phối iOS (No iOS Build):** Không đóng gói file `.ipa` hay phân phối iOS thật vì yêu cầu tài khoản Apple Developer trả phí (\$99/năm). App chỉ được build phân phối Android (`.apk` / `.aab` qua EAS Build với keystore do EAS quản lý) và mới kiểm chứng iOS ở mức `tsc`, Jest và TypeScript/layout logic (`app/_layout.tsx` màn che `inactive`).
- **Nền tảng kiểm chứng UI E2E:** Maestro smoke suite hiện chạy trên **Android Emulator** (`ubuntu-latest` KVM).
- **Hành vi mạng Free Tier (`ADR-0015`):** Render Web Service Free tự ngủ sau 15 phút nhàn rỗi (thời gian khởi động lại container ~43–60 giây). Mobile đặt HTTP timeout `65 giây` kèm backoff mũ nên đồng bộ nền tự hồi phục khi mạng/API thức dậy.
- **Hiệu năng tải cao (Load Test):** Chưa chạy benchmark k6/wrk hàng trăm user đồng thời quy mô lớn trên `/sync/push` và `/sync/pull`.
- **Xử lý trùng ngân sách sống (`ADR-0013` — `Accepted`):** Chấp nhận trường hợp biên nếu sửa hạn mức trên bản đang hiển thị rồi máy khác sync về bản trùng có `id` nhỏ hơn, UI chuyển sang bản kia nên phần sửa trông như "biến mất".
- **Bảo mật PIN & dữ liệu local:** Khóa PIN / Sinh trắc học **chỉ là cổng giao diện (UI gate)** có giới hạn thử sai & khóa tạm tăng dần lưu bền trong `SecureStore`; cơ sở dữ liệu SQLite cục bộ (`expense.db`) **không mã hóa ở tầng lưu trữ (không dùng SQLCipher)**. Thiết bị chưa đăng ký sinh trắc học dùng PIN `4–12` số (khuyến nghị 6 số) băm SHA-256 kèm salt (`@noble/hashes`).

---

## Những vấn đề khó đã gặp (Engineering War Stories)

1. **Lỗ hổng `cursor` khi transaction commit lệch thứ tự:** `BIGSERIAL` toàn cục khiến TX-10 commit sau TX-11 bị client bỏ sót vĩnh viễn -> giải bằng `user_sync_counters ... FOR UPDATE` theo từng `user_id` (và kiểm chứng lại qua smoke test 2 push song song qua Neon connection pooler).
2. **Mất dữ liệu âm thầm do lệch đồng hồ (`ADR-0008`):** Máy chậm giờ nếu vẫn push sẽ thua LWW và bị ghi đè -> đặt cờ bền tạm dừng push, giữ `outbox`, lưu `skipped_from_version`, tự kéo bù khi đồng hồ ổn.
3. **Retry `/sync/push` khi mất gói HTTP 200:** Client gửi lại đúng `op_id`, server tra `processed_ops(user_id, op_id)` trong cùng transaction để trả nguyên kết quả cũ.
4. **Lệch múi giờ quanh nửa đêm trong báo cáo tháng:** Lưu bất biến `occurred_local_date` (`YYYY-MM-DD`) theo giờ địa phương lúc tạo giao dịch.
5. **Strict Refresh Token Rotation vs đứt mạng / OS kill (`ADR-0012`):** Khi `/auth/refresh` bị coi là reuse, app giữ nguyên SQLite + `outbox`, chuyển sang `"auth_required"`, cho phép đăng nhập lại cùng tài khoản và đẩy tiếp các op đang chờ.
6. **Bẫy sentinel năm `9999` từ fuzzer (`FUZZ_SEED=201293`, `185403`):** Gỡ bỏ sentinel `deleted_at` và unique index cục bộ để khử trùng ngân sách thuần túy lúc đọc (`ADR-0013`).
7. **`database is locked` hai kết nối của `expo-sqlite` trên Android thật:** `withExclusiveTransactionAsync` mở kết nối thứ 2 (`useNewConnection: true`) gây `SQLITE_BUSY` với `useDbQuery` -> bật `PRAGMA journal_mode = WAL`, `PRAGMA busy_timeout = 5000`, và hàng đợi ghi FIFO ([`serialize.ts`](apps/mobile/src/db/serialize.ts)).

---

## Cấu trúc Monorepo

| Gói / Thư mục                              | Vai trò                                                                                                                                                                                                                                                  |
| :----------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/sync-core`](packages/sync-core) | Pure TypeScript sync kernel: HLC (`hlc.ts`), field-level LWW merge (`merge.ts`), Zod schemas (`schemas.ts`), `resolveEffectiveCategoryParents`, `resolveEffectiveLiveBudgets`, Sentry PII scrubber (`telemetry-scrub.ts`)                                |
| [`apps/mobile`](apps/mobile)               | React Native / Expo Router UI, SQLite (`src/db`), `SyncEngine` & 65s timeout (`src/sync`), HTTPS prod guard (`src/config/api-url.ts`), `@sentry/react-native` (`attachScreenshot: false`), PIN Lock + Privacy Curtain (`src/security`), EAS (`eas.json`) |
| [`apps/api`](apps/api)                     | NestJS 12 API (`/auth/*`, `DELETE /me`, `/sync/push`, `/sync/pull`, `/health`), Argon2id (`m=19456,t=2,p=1`), `TRUST_PROXY_HOPS` + `LoginAccountThrottlerGuard`, Redis/In-Memory throttler (`ADR-0015`), `@sentry/nestjs`, non-root `Dockerfile`         |
| [`scripts`](scripts)                       | `post-deploy-smoke.mjs`, `pg-backup-encrypted.sh`, `pg-backup-restore-drill.sh`, `ci-maestro-smoke.sh`, `e2e-push-device-b.mjs`                                                                                                                          |
| [`docs/adr`](docs/adr)                     | 15 Architecture Decision Records (`ADR-0001` – `ADR-0015`)                                                                                                                                                                                               |

---

## Tài liệu chi tiết & Kịch bản Demo

- [Kiến trúc hệ thống & Luồng dữ liệu](docs/architecture.md)
- [Giao thức đồng bộ & Hỏi đáp phỏng vấn](docs/sync-protocol.md)
- [Kịch bản quay video demo 2 thiết bị](docs/demo-video-script.md)
- [Tài liệu thiết kế gốc (`B9` / `F1` / `F3`)](docs/system-design.md)
- [Sổ nợ kiểm chứng (`VD-01` – `VD-03`)](docs/verification-debt.md)

---

## Chạy nhanh (Quickstart Local)

Yêu cầu: Node.js `>= 22` (khuyến nghị Node 24), `pnpm`, Docker Compose.

```bash
# 1. Cài dependencies
pnpm install --frozen-lockfile

# 2. Bật PostgreSQL 16 & Redis 7 (nếu cổng 6379 đã bận, truyền REDIS_PORT=16379)
docker compose up -d --wait

# 3. Chạy Prisma migrations
DATABASE_URL="postgresql://expense:dev_password_change_me@localhost:5432/expense" \
DIRECT_DATABASE_URL="postgresql://expense:dev_password_change_me@localhost:5432/expense" \
  pnpm --filter api prisma:deploy

# 4. Kiểm tra format, lint, typecheck và toàn bộ unit/integration tests
pnpm format:check
pnpm lint
pnpm typecheck
DATABASE_URL="postgresql://expense:dev_password_change_me@localhost:5432/expense" \
DIRECT_DATABASE_URL="postgresql://expense:dev_password_change_me@localhost:5432/expense" \
REDIS_URL="redis://localhost:6379" \
JWT_ACCESS_SECRET="$(openssl rand -hex 24)" \
  pnpm test

# 5. Stress test đa thiết bị (50 seed chaos ngẫu nhiên)
FUZZ_RANDOM_COUNT=50 pnpm --filter mobile test -- sync-chaos-fuzz.test.ts
```

---

## Sao lưu mã hóa (`age`) & Hướng dẫn tự giải mã / khôi phục

Vì repository này **công khai**, mọi artifact backup tải lên từ workflow [`.github/workflows/backup-postgres.yml`](.github/workflows/backup-postgres.yml) (chỉ chạy trên `main` qua `schedule` hoặc `workflow_dispatch`, không chạy trên PR từ fork) đều được **mã hóa stream bằng `age` trước khi ghi ra tệp `.dump.age`** — tuyệt đối không lưu bản dump plaintext trên GitHub Actions.

1. **Tạo cặp khóa một lần trên máy cá nhân của bạn:**
   ```bash
   age-keygen -o expense-backup.age-key
   # Dòng "# public key: age1..." -> gắn vào GitHub Secret: BACKUP_AGE_PUBLIC_KEY
   # Dòng "AGE-SECRET-KEY-1..." -> GIỮ NGOÀI REPO (trình quản lý mật khẩu / ổ cá nhân), TUYỆT ĐỐI không đẩy lên GitHub.
   ```
2. **Giải mã & khôi phục khi cần phục hồi DB từ file artifact `expense-backup-*.dump.age`:**
   ```bash
   # Bước 1: Kiểm tra toàn vẹn SHA-256
   sha256sum -c expense-backup-YYYYMMDDTHHMMSSZ.dump.age.sha256

   # Bước 2: Giải mã bằng khóa bí mật của bạn và đổ thẳng vào Postgres đích (khuyên test trên branch Neon mới trước)
   age -d -i expense-backup.age-key expense-backup-YYYYMMDDTHHMMSSZ.dump.age \
     | pg_restore --clean --if-exists --no-owner --no-acl -d "$TARGET_DIRECT_DATABASE_URL"
   ```
3. **Diễn tập tự động trong CI:** Mỗi lần chạy `ci.yml`, script [`scripts/pg-backup-restore-drill.sh`](scripts/pg-backup-restore-drill.sh) tạo khóa `age` tạm và dữ liệu giả tổng hợp, dump mã hóa, kiểm chứng file không chứa plaintext `PGDMP`, giải mã + khôi phục sang DB mới và đối chiếu 100% số dòng từng bảng + tổng `amount_minor`.
