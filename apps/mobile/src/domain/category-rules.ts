import { resolveEffectiveCategoryParents, type CategoryHierarchyNode } from "sync-core";

export { resolveEffectiveCategoryParents, type CategoryHierarchyNode };

export type CategoryType = "income" | "expense";

export interface CategoryNode {
  id: string;
  parent_id: string | null;
  type: CategoryType;
  deleted_at: string | null;
}

export function validateCategoryName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 60) {
    throw new Error("Tên danh mục phải từ 1 đến 60 ký tự");
  }
  return trimmed;
}

/**
 * Ràng buộc cây danh mục tối đa 2 cấp (ADR-0003):
 * - Không tự tham chiếu chính mình.
 * - Cha phải tồn tại, chưa bị xóa mềm, là danh mục cấp 1 (parent_id === null), và cùng `type`.
 * - Danh mục đang có con sống không được phép biến thành danh mục con (tránh thành cây 3 cấp).
 */
export function validateCategoryPlacement(
  input: { id: string; parent_id: string | null; type: CategoryType },
  allCategories: CategoryNode[],
): void {
  const live = allCategories.filter((c) => c.deleted_at === null);

  const hasLivingChildren = live.some((c) => c.id !== input.id && c.parent_id === input.id);
  if (input.parent_id !== null && hasLivingChildren) {
    throw new Error("Danh mục đang có danh mục con, không thể lồng thêm cấp");
  }

  if (input.parent_id === null) return;

  if (input.parent_id === input.id) {
    throw new Error("Danh mục không thể tự làm cha của chính mình");
  }

  const parent = live.find((c) => c.id === input.parent_id);
  if (!parent) {
    throw new Error("Danh mục cha không tồn tại hoặc đã bị xóa");
  }
  if (parent.parent_id !== null) {
    throw new Error("Chỉ hỗ trợ cây danh mục tối đa 2 cấp");
  }
  if (parent.type !== input.type) {
    throw new Error("Danh mục con phải cùng loại Thu/Chi với danh mục cha");
  }
}
