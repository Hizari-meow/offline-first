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
5. **Phát hiện 2 lỗi hội tụ tinh vi nhờ Model-Based Chaos/Fuzz Testing:**
   - Fuzz test trên 3 thiết bị SQLite với mất mạng ngẫu nhiên sau commit và lệch giờ ±18h phát hiện: (a) local budget conflict guard bịa `updated_at` mới làm `pickMaxIso` phân kỳ vĩnh viễn với server; (b) bản ghi ngân sách tạm ẩn bị kẹt vĩnh viễn nếu bản ghi chặn bị xóa cục bộ sau đó. Đã khắc phục triệt để bằng sentinel tombstone `"9999-12-31T23:59:59.999Z"` + cơ chế tự khôi phục [`restoreSuppressedBudgetIfFree`](apps/mobile/src/db/records.ts).
6. **Kiểm chứng trên thiết bị Android thật (`VD-01..03`) trong CI:**
   - GitHub Actions chạy Android Emulator (KVM) cài APK release (`expo-sqlite` thật) + **Maestro** + NestJS API & PostgreSQL sống: tạo ví/lưu trữ (`ADR-0007`), tạo giao dịch offline, cold restart, đồng bộ tài khoản thật, đẩy giao dịch từ Thiết bị B và xác minh UI tự cập nhật không cần kéo tải lại.

---

## Cấu trúc Monorepo

| Gói / Thư mục                              | Vai trò                                                                                                                                                                                              |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/sync-core`](packages/sync-core) | Pure TypeScript sync kernel: HLC (`hlc.ts`), field-level LWW merge (`merge.ts`), Zod schemas (`schemas.ts`), clock clamp (`clamp.ts`), `resolveEffectiveCategoryParents` (`categories.ts`)           |
| [`apps/mobile`](apps/mobile)               | React Native / Expo Router UI, SQLite schema/queries (`src/db`), atomic `mutate` & `SyncEngine` (`src/sync`), auth single-flight & onboarding policy (`src/auth`)                                    |
| [`apps/api`](apps/api)                     | NestJS 12 REST API (`/auth/*`, `/sync/push`, `/sync/pull`, `/health`), Prisma PostgreSQL composite multi-tenant schema, Argon2id + Refresh Token Rotation, Redis fail-open rate limiter (`ADR-0011`) |
| [`docs/adr`](docs/adr)                     | 12 Architecture Decision Records ghi lại bối cảnh, lựa chọn và đánh đổi từng quyết định                                                                                                              |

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
