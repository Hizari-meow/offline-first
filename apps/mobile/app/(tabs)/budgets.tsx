import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { listBudgetProgress, listCategories } from "../../src/db/queries";
import { formatMoney, parseMoneyInput } from "../../src/domain";
import { deleteBudget, upsertBudget } from "../../src/features/budgets/actions";
import { useDbQuery } from "../../src/features/shared/useDbQuery";
import { useUiStore } from "../../src/store/ui-store";
import {
  Card,
  EmptyState,
  FormField,
  PeriodStepper,
  PrimaryButton,
  ScreenContainer,
} from "../../src/ui/components";
import { radius, spacing, useTheme } from "../../src/ui/theme";

export default function BudgetsScreen() {
  const t = useTheme();
  const selectedPeriod = useUiStore((s) => s.selectedPeriod);
  const setSelectedPeriod = useUiStore((s) => s.setSelectedPeriod);

  const [modalVisible, setModalVisible] = useState(false);
  const [categoryId, setCategoryId] = useState("");
  const [limitInput, setLimitInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const budgetsQuery = useDbQuery(
    (db) => listBudgetProgress(db, selectedPeriod),
    [],
    [selectedPeriod],
    ["budget", "transaction", "category"],
  );
  const expenseCategoriesQuery = useDbQuery(
    (db) => listCategories(db, "expense"),
    [],
    [],
    ["category"],
  );

  const openModal = (prefillCategoryId?: string, prefillLimit?: number) => {
    const firstCat = prefillCategoryId ?? expenseCategoriesQuery.data[0]?.id ?? "";
    setCategoryId(firstCat);
    setLimitInput(prefillLimit ? String(prefillLimit) : "");
    setError(null);
    setModalVisible(true);
  };

  const handleSave = async () => {
    setError(null);
    try {
      const limitMinor = parseMoneyInput(limitInput, "VND");
      await upsertBudget({
        category_id: categoryId,
        period: selectedPeriod,
        limit_minor: limitMinor,
      });
      setModalVisible(false);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <ScreenContainer
      title="Ngân sách"
      rightAction={
        <PrimaryButton
          testID="btn-open-budget-modal"
          label="Đặt hạn mức"
          icon="add"
          onPress={() => openModal()}
        />
      }
    >
      <PeriodStepper period={selectedPeriod} onChange={setSelectedPeriod} />

      {budgetsQuery.data.length === 0 ? (
        <EmptyState
          icon="pie-chart-outline"
          title={`Chưa có ngân sách tháng ${selectedPeriod}`}
          hint="Đặt hạn mức cho danh mục cha sẽ tự động gộp cả chi tiêu danh mục con."
        />
      ) : (
        budgetsQuery.data.map((b) => {
          const badge =
            b.status === "over"
              ? {
                  label: "Vượt hạn mức",
                  icon: "alert-circle" as const,
                  fg: t.expense,
                  bg: t.dangerBg,
                }
              : b.status === "warning"
                ? {
                    label: "Sắp vượt (≥80%)",
                    icon: "warning" as const,
                    fg: t.warning,
                    bg: t.warningBg,
                  }
                : { label: "An toàn", icon: "checkmark-circle" as const, fg: t.income, bg: t.okBg };

          return (
            <Card key={b.id}>
              <View style={styles.rowBetween}>
                <Text style={[styles.catName, { color: t.textPrimary }]}>{b.category_name}</Text>
                <View style={[styles.badge, { backgroundColor: badge.bg }]}>
                  <Ionicons name={badge.icon} size={14} color={badge.fg} />
                  <Text style={{ color: badge.fg, fontSize: 12, fontWeight: "700" }}>
                    {badge.label}
                  </Text>
                </View>
              </View>

              <View style={[styles.track, { backgroundColor: t.surfaceMuted }]}>
                <View
                  style={[
                    styles.fill,
                    {
                      width: `${Math.min(100, b.percent_used)}%`,
                      backgroundColor: badge.fg,
                    },
                  ]}
                />
              </View>

              <View style={styles.rowBetween}>
                <Text style={[styles.meta, { color: t.textSecondary }]}>
                  Đã chi: {formatMoney(b.spent_minor, "VND")} / {formatMoney(b.limit_minor, "VND")}{" "}
                  ({b.percent_used}%)
                </Text>
                <Text
                  style={[
                    styles.meta,
                    { color: b.remaining_minor < 0 ? t.expense : t.textPrimary },
                  ]}
                >
                  {b.remaining_minor < 0
                    ? `Vượt ${formatMoney(Math.abs(b.remaining_minor), "VND")}`
                    : `Còn ${formatMoney(b.remaining_minor, "VND")}`}
                </Text>
              </View>

              <View style={styles.btnRow}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Sửa ngân sách ${b.category_name}`}
                  onPress={() => openModal(b.category_id, b.limit_minor)}
                  style={[styles.miniBtn, { borderColor: t.border }]}
                >
                  <Ionicons name="create-outline" size={16} color={t.textPrimary} />
                  <Text style={{ color: t.textPrimary }}>Sửa</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Xóa ngân sách ${b.category_name}`}
                  onPress={() => void deleteBudget(b.id)}
                  style={[styles.miniBtn, { borderColor: t.border }]}
                >
                  <Ionicons name="trash-outline" size={16} color={t.expense} />
                  <Text style={{ color: t.expense }}>Xóa</Text>
                </Pressable>
              </View>
            </Card>
          );
        })
      )}

      <Modal
        visible={modalVisible}
        animationType="slide"
        onRequestClose={() => setModalVisible(false)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: t.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.textPrimary }]}>
              Ngân sách tháng {selectedPeriod}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đóng"
              onPress={() => setModalVisible(false)}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={24} color={t.textPrimary} />
            </Pressable>
          </View>

          <KeyboardAvoidingView
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            style={styles.modalSafe}
          >
            <ScrollView
              contentContainerStyle={styles.modalBody}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={[styles.label, { color: t.textSecondary }]}>Chọn danh mục chi tiêu</Text>
              <View style={styles.chipRow}>
                {expenseCategoriesQuery.data.map((cat) => {
                  const active = cat.id === categoryId;
                  return (
                    <Pressable
                      key={cat.id}
                      accessibilityRole="button"
                      accessibilityLabel={`Danh mục ${cat.name}`}
                      onPress={() => setCategoryId(cat.id)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? t.accent : t.surfaceMuted,
                          borderColor: active ? t.accent : t.border,
                        },
                      ]}
                    >
                      <Text style={{ color: active ? "#FFFFFF" : t.textPrimary }}>
                        {cat.parent_id ? `↳ ${cat.name}` : cat.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <FormField
                testID="input-budget-limit"
                label="Hạn mức tháng (VND)"
                value={limitInput}
                onChangeText={setLimitInput}
                keyboardType="numeric"
                placeholder="2000000"
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
              />
              {error ? <Text style={{ color: t.expense, fontWeight: "600" }}>{error}</Text> : null}
              <PrimaryButton
                testID="btn-save-budget"
                label="Lưu ngân sách"
                icon="checkmark-outline"
                onPress={() => void handleSave()}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  catName: { fontSize: 16, fontWeight: "700" },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  track: { height: 10, borderRadius: 5, overflow: "hidden" },
  fill: { height: 10, borderRadius: 5 },
  meta: { fontSize: 12, fontVariant: ["tabular-nums"] },
  btnRow: { flexDirection: "row", gap: spacing.sm },
  miniBtn: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  modalSafe: { flex: 1 },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: { fontSize: 18, fontWeight: "700" },
  closeBtn: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  modalBody: { padding: spacing.lg, gap: spacing.md },
  label: { fontSize: 13, fontWeight: "600" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: "center",
  },
});
