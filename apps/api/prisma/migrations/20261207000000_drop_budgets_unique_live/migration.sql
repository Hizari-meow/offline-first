-- ADR-0013: bỏ partial unique index budgets_unique_live ở tầng lưu trữ, chuyển sang khử trùng tại thời điểm đọc.
DROP INDEX IF EXISTS "budgets_unique_live";
CREATE INDEX IF NOT EXISTS "budgets_cat_period_idx"
  ON "budgets"("user_id", "category_id", "period")
  WHERE "deleted_at" IS NULL;
