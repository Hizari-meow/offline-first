export interface CategoryHierarchyNode {
  id: string;
  parent_id: string | null;
  type: "income" | "expense";
  deleted_at: string | null;
}

/**
 * Chuẩn hóa cây danh mục tối đa 2 cấp tại thời điểm đọc (ADR-0003 Mục 3 — Accepted).
 *
 * Thứ tự đơn nghĩa:
 * Tiền điều kiện (chỉ xét bản ghi sống, cha phải sống)
 * -> Bước 1: Cắt cạnh nếu cha khác `type` với con (tránh u(thu)->p(thu)->r(chi) làm mất liên kết u->p)
 * -> Bước 2: Phá chu trình (cắt nút có `id` nhỏ nhất theo thứ tự từ điển trong mỗi chu trình)
 * -> Bước 3: Nén chuỗi sâu > 2 về gốc cấp 1.
 *
 * Hàm thuần, bất biến theo thứ tự đầu vào và lũy đẳng; không ghi đè `parent_id` trong DB.
 */
export function resolveEffectiveCategoryParents(
  categories: readonly CategoryHierarchyNode[],
): Map<string, string | null> {
  const byId = new Map<string, CategoryHierarchyNode>();
  for (const cat of categories) {
    if (cat.deleted_at === null) {
      byId.set(cat.id, cat);
    }
  }

  // Tiền điều kiện + Bước 1: bỏ tham chiếu tới nút không sống HOẶC khác `type`.
  const parentMap = new Map<string, string | null>();
  for (const [id, cat] of byId) {
    const parent = cat.parent_id !== null ? byId.get(cat.parent_id) : undefined;
    if (parent && parent.type === cat.type) {
      parentMap.set(id, parent.id);
    } else {
      parentMap.set(id, null);
    }
  }

  // Bước 2: Phá mọi chu trình có hướng bằng 1 quy tắc duy nhất: cắt nút min(id) trong chu trình.
  const visited = new Set<string>();
  for (const startId of byId.keys()) {
    if (visited.has(startId)) continue;

    const path: string[] = [];
    const posInPath = new Map<string, number>();
    let curr: string | null = startId;

    while (curr !== null && !visited.has(curr)) {
      const hitAt = posInPath.get(curr);
      if (hitAt !== undefined) {
        const cycle = path.slice(hitAt);
        let minId = cycle[0]!;
        for (let i = 1; i < cycle.length; i += 1) {
          if (cycle[i]! < minId) {
            minId = cycle[i]!;
          }
        }
        parentMap.set(minId, null);
        break;
      }

      posInPath.set(curr, path.length);
      path.push(curr);
      curr = parentMap.get(curr) ?? null;
    }

    for (const nodeId of path) {
      visited.add(nodeId);
    }
  }

  // Bước 3: Rừng không chu trình cùng `type` -> nén mọi nút sâu >= 3 thẳng về nút gốc cấp 1.
  const effectiveParent = new Map<string, string | null>();
  for (const id of byId.keys()) {
    const immediate = parentMap.get(id) ?? null;
    if (immediate === null) {
      effectiveParent.set(id, null);
      continue;
    }

    let root = immediate;
    while (true) {
      const next = parentMap.get(root) ?? null;
      if (next === null) break;
      root = next;
    }
    effectiveParent.set(id, root);
  }

  return effectiveParent;
}
