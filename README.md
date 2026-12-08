# Expense Tracker — Offline-First Personal Finance

Ứng dụng quản lý chi tiêu cá nhân kiến trúc **offline-first** chạy trên di động (**React Native / Expo 58 + `expo-sqlite`**) đồng bộ hai chiều với backend (**NestJS 12 + Prisma 6 + PostgreSQL 16 + Redis 7**), dùng chung lõi đồng bộ thuần TypeScript (`packages/sync-core`) trên toàn monorepo.

Mọi thao tác ghi đều chạy cục bộ vào SQLite trước (phản hồi tức thì ngay cả khi mất mạng hoàn toàn) và tự động hội tụ giữa nhiều thiết bị khi kết nối lại.

---

## Điểm nhấn kỹ thuật (Hard Problems Solved)

1. **Per-field LWW với Hybrid Logical Clock (HLC) & Delete-Wins Tombstones:**
   - Hai thiết bị sửa hai trường khác nhau của cùng giao dịch khi offline (`amount_minor` vs `note`) hội tụ giữ cả hai, không ghi đè mất dữ liệu ([`merge.ts`](packages/sync-core/src/merge.ts)).
   - Xóa mềm (`deleted_at`) luôn thắng mọi chỉnh sửa đến sau hoặc song song để tránh hồi sinh bản ghi.
2. **Per-user Monotonic Cursor không hở lỗ trống dưới ghi đồng thời:**
   - Thay vì `BIGSERIAL` toàn cục (gây bỏ sót sự kiện khi transaction sau commit trước), server cấp `server_version` riêng từng user và khóa hàng bằng `SELECT ... FOR UPDATE` trên `user_sync_counters` ([`sync.service.ts`](apps/api/src/sync/sync.service.ts)), kèm kiểm tra `processed_ops(user_id, op_id)` để retry idempotent khi đứt mạng giữa đường phản hồi.
3. **Chuẩn hóa cây danh mục 2 cấp tại thời điểm đọc (`ADR-0003` §3):**
   - `resolveEffectiveCategoryParents` phá chu trình (`argmin(id)` theo từ điển), nén độ sâu > 2 về gốc, và cắt cạnh lệch `type` ở tầng đọc mà không sửa ngầm `parent_id` thô trong SQLite, giúp kéo dữ liệu thiếu thứ tự qua nhiều trang vẫn khôi phục nguyên vẹn quan hệ cha-con ([`categories.ts`](packages/sync-core/src/categories.ts)).
4. **Chống lệch đồng hồ đa tầng (`ADR-0008`):**
   - Server từ chối từng op lệch tương lai `+24h`; client phát hiện bản ghi pull lệch `> 24h` so với giờ máy sẽ đặt cờ bền **tạm dừng push** (giữ nguyên `outbox`), lưu `skipped_from_version`, và tự lùi cursor kéo bù ngay khi đồng hồ bình thường.
5. **Phát hiện & giải quyết triệt để 2 lỗi hội tụ tinh vi nhờ Model-Based Chaos/Fuzz Testing:**
   - Fuzz test trên 3 thiết bị SQLite với mất mạng ngẫu nhiên sau commit và lệch giờ ±18h phát hiện: (a) `FUZZ_SEED=201293` — push ack nâng `cursor` nhầm qua các op peer chưa pull và xung đột ngân sách bịa `updated_at`; (b) `FUZZ_SEED=185403` — ngân sách trùng `(category_id, period)` tạm ẩn bằng tombstone giả bị kẹt vĩnh viễn khi bản ghi chặn bị xóa.
   - Đã loại bỏ hoàn toàn sentinel tombstone và xử lý trùng live budget thuần túy tại tầng đọc (`resolveEffectiveLiveBudgets` giữ `id` nhỏ nhất, [`budgets.ts`](packages/sync-core/src/budgets.ts), `ADR-0013`), giữ cả `201293` & `185403` làm regression seed cố định.
6. **Kiểm chứng trên thiết bị Android thật (`VD-01..03`) & Stage 6 trong CI:**
   - GitHub Actions chạy Android Emulator (KVM) cài APK release (`expo-sqlite` thật) + **Maestro** + NestJS API & PostgreSQL sống: offline CRUD + cold restart, đồng bộ tài khoản, live pull từ Thiết bị B, biểu đồ 12 tháng, xuất CSV an toàn, App Lock PIN, và xóa tài khoản `DELETE /me`.

---

## Giới hạn hiện tại (Known Limitations)

- **Nền tảng kiểm chứng UI E2E:** Maestro smoke suite hiện chạy trên **Android Emulator** (`ubuntu-latest` KVM); chưa chạy trực tiếp trên iOS Simulator / thiết bị iOS vật lý (iOS mới kiểm chứng qua `tsc`, Jest và `expo export` bundle).
- **Hiệu năng tải cao (Load Test):** Chưa chạy benchmark k6/wrk đa user đồng thời quy mô lớn trên `/sync/push` và `/sync/pull`.
- **Xử lý trùng ngân sách sống (`ADR-0013` — `Accepted`):** Bỏ unique index cục bộ để tránh trạng thái giả trong dữ liệu sync, thay bằng deduplicate tất định lúc đọc (`id` nhỏ nhất). Chấp nhận trường hợp biên: nếu sửa hạn mức trên bản đang hiển thị rồi máy khác sync về bản trùng có `id` nhỏ hơn, UI chuyển sang bản kia nên phần sửa trông như "biến mất".
- **Bảo mật PIN & dữ liệu local:** Khóa PIN / Sinh trắc học **chỉ là cổng giao diện (UI gate)**, có giới hạn số lần thử sai kèm thời gian chờ tăng dần lưu bền trong `SecureStore`; cơ sở dữ liệu SQLite cục bộ (`expense.db`) **không mã hóa ở tầng lưu trữ (không dùng SQLCipher)**.
- **Sinh trắc học trên thiết bị/Emulator:** Thiết bị chưa đăng ký vân tay/FaceID (bao gồm Android Emulator CI) sẽ dùng fallback mã PIN 4–12 số (khuyến nghị 6 số) băm SHA-256 kèm salt (`@noble/hashes`) trong `SecureStore`.

---

## Những vấn đề khó đã gặp (Engineering War Stories)

1. **Lỗ hổng `cursor` khi transaction commit lệch thứ tự:** Nếu dùng `BIGSERIAL` toàn cục, TX-10 commit sau TX-11 khiến client kéo tới 11 và bỏ sót vĩnh viễn 10 -> giải quyết bằng `user_sync_counters ... FOR UPDATE` tuần tự theo `user_id`.
2. **Mất dữ liệu âm thầm do lệch đồng hồ (`ADR-0008`):** Nếu máy bị chậm giờ mà vẫn push, HLC cũ sẽ thua LWW trên server -> đặt cờ bền **tạm dừng push**, giữ nguyên `outbox`, lưu `skipped_from_version`, tự kéo bù khi giờ bình thường.
3. **Retry `/sync/push` khi mất gói HTTP 200:** Client gửi lại đúng `op_id`, server tra `processed_ops(user_id, op_id)` trong cùng transaction để trả nguyên kết quả cũ (`applied`/`rejected`) mà không nhân đôi `server_version`.
4. **Lệch múi giờ quanh nửa đêm trong báo cáo tháng:** Không suy diễn tháng từ `occurred_at` UTC lúc query; lưu bất biến `occurred_local_date` (`YYYY-MM-DD`) theo giờ địa phương lúc tạo giao dịch.
5. **Strict Refresh Token Rotation vs đứt mạng / OS kill (`ADR-0012`):** Khi `/auth/refresh` bị coi là reuse, app giữ nguyên toàn bộ SQLite + `outbox`, chuyển sang trạng thái `Cần đăng nhập`, và cho đồng bộ tiếp ngay khi đăng nhập lại đúng tài khoản.
6. **Bẫy sentinel năm `9999` từ fuzzer (`FUZZ_SEED=201293`, `185403`):** Sentinel trong `deleted_at` có nguy cơ lọt ra outbox/server nếu rò rỉ biên giới -> chuyển sang read-time deduplication sạch sẽ (`ADR-0013`), khóa hai seed `201293` & `185403` thành hồi quy bắt buộc.
7. **`database is locked` hai kết nối của `expo-sqlite` trên Android thật:** `withExclusiveTransactionAsync` của `expo-sqlite` mở một kết nối SQLite thứ hai (`useNewConnection: true`, mặc định `busy_timeout = 0`) nên các truy vấn `useDbQuery` ở kết nối chính gây `SQLITE_BUSY` khi chưa bật WAL. Đã giải quyết bằng `PRAGMA journal_mode = WAL`, đặt `PRAGMA busy_timeout = 5000` trên từng kết nối transaction, và hàng đợi ghi FIFO ([`serialize.ts`](apps/mobile/src/db/serialize.ts)).

---

## Cấu trúc Monorepo

| Gói / Thư mục                              | Vai trò                                                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/sync-core`](packages/sync-core) | Pure TypeScript sync kernel: HLC (`hlc.ts`), field-level LWW merge (`merge.ts`), Zod schemas (`schemas.ts`), clock clamp (`clamp.ts`), `resolveEffectiveCategoryParents` (`categories.ts`), `resolveEffectiveLiveBudgets` (`budgets.ts`)       |
| [`apps/mobile`](apps/mobile)               | React Native / Expo Router UI, SQLite schema/queries (`src/db`), atomic `mutate` & `SyncEngine` (`src/sync`), auth single-flight & onboarding policy (`src/auth`), CSV export (`src/features/export`), PIN/Biometric App Lock (`src/security`) |
| [`apps/api`](apps/api)                     | NestJS 12 REST API (`/auth/*`, `DELETE /me`, `/sync/push`, `/sync/pull`, `/health`), Prisma PostgreSQL composite multi-tenant schema, Argon2id + Refresh Token Rotation, Redis fail-open rate limiter (`ADR-0011`)                             |
| [`docs/adr`](docs/adr)                     | 14 Architecture Decision Records ghi lại bối cảnh, lựa chọn và đánh đổi từng quyết định                                                                                                                                                        |

---

## Tài liệu chi tiết

- [Kiến trúc hệ thống & Luồng dữ liệu](docs/architecture.md)
- [Giao thức đồng bộ & Hỏi đáp phỏng vấn](docs/sync-protocol.md)
- [Tài liệu thiết kế gốc](docs/system-design.md)
- [Sổ nợ kiểm chứng (`VD-01` – `VD-03`)](docs/verification-debt.md)

---

## Chạy nhanh (Quickstart)

Yêu cầu: Node.js `>= 22` (khuyến nghị Node 24), `pnpm`, Docker Compose.

```bash
# 1. Cài dependencies
pnpm install --frozen-lockfile

# 2. Bật PostgreSQL 16 & Redis 7 (nếu cổng 6379 đã bận, truyền REDIS_PORT=16379)
docker compose up -d --wait

# 3. Chạy Prisma migrations
DATABASE_URL="postgresql://expense:dev_password_change_me@localhost:5432/expense" \
  pnpm --filter api prisma:deploy

# 4. Kiểm tra format, lint, typecheck và toàn bộ unit/integration tests
pnpm format:check
pnpm lint
pnpm typecheck
DATABASE_URL="postgresql://expense:dev_password_change_me@localhost:5432/expense" \
REDIS_URL="redis://localhost:6379" \
JWT_ACCESS_SECRET="dev_test_jwt_secret_at_least_32_characters_long" \
  pnpm test

# 5. Stress test đa thiết bị (ví dụ 50 seed chaos ngẫu nhiên)
FUZZ_RANDOM_COUNT=50 pnpm --filter mobile test -- sync-chaos-fuzz.test.ts

# 6. Chạy dev server riêng lẻ
pnpm dev:api
pnpm dev:mobile
```
