import { Ionicons } from "@expo/vector-icons";
import { useEffect, useState } from "react";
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
import type { CategoryItem, TransactionRow, WalletBalance } from "../../../db/queries";
import {
  formatMoney,
  getCurrencyDecimals,
  parseMoneyInput,
  toLocalDate,
  type TransactionType,
} from "../../../domain";
import { FormField, PrimaryButton } from "../../../ui/components";
import { radius, spacing, useTheme } from "../../../ui/theme";
import { deleteTransaction, saveTransaction } from "../actions";

interface Props {
  visible: boolean;
  editing: TransactionRow | null;
  wallets: readonly WalletBalance[];
  categories: readonly CategoryItem[];
  onClose: () => void;
}

const TX_TYPES: readonly { key: TransactionType; label: string }[] = [
  { key: "expense", label: "Chi tiêu" },
  { key: "income", label: "Thu nhập" },
  { key: "transfer", label: "Chuyển ví" },
];

function minorToEditableString(amountMinor: number, currency: string): string {
  const decimals = getCurrencyDecimals(currency);
  if (decimals === 0) return String(amountMinor);
  const scale = 10 ** decimals;
  const intPart = Math.floor(amountMinor / scale);
  const fracPart = String(amountMinor % scale).padStart(decimals, "0");
  return `${intPart}.${fracPart}`;
}

export function TransactionFormModal({ visible, editing, wallets, categories, onClose }: Props) {
  const t = useTheme();
  const activeWallets = wallets.filter((w) => !w.archived);
  const [type, setType] = useState<TransactionType>("expense");
  const [walletId, setWalletId] = useState<string>("");
  const [toWalletId, setToWalletId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [amountInput, setAmountInput] = useState("");
  const [localDate, setLocalDate] = useState(() => toLocalDate(new Date()));
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setError(null);
    if (editing) {
      setType(editing.type);
      setWalletId(editing.wallet_id);
      setToWalletId(editing.to_wallet_id);
      setCategoryId(editing.category_id);
      setAmountInput(minorToEditableString(editing.amount_minor, editing.wallet_currency));
      setLocalDate(editing.occurred_local_date);
      setNote(editing.note ?? "");
    } else {
      const firstWallet = activeWallets[0]?.id ?? wallets[0]?.id ?? "";
      setType("expense");
      setWalletId(firstWallet);
      setToWalletId(activeWallets[1]?.id ?? null);
      setCategoryId(null);
      setAmountInput("");
      setLocalDate(toLocalDate(new Date()));
      setNote("");
    }
  }, [visible, editing]);

  const selectedWallet = wallets.find((w) => w.id === walletId) ?? activeWallets[0];
  const sameCurrencyTargets = activeWallets.filter(
    (w) => w.id !== walletId && w.currency === (selectedWallet?.currency ?? "VND"),
  );
  const filteredCategories = categories.filter((c) => c.type === type);
  const parentCategories = filteredCategories.filter((c) => c.parent_id === null);

  const handleSave = async () => {
    if (!selectedWallet) {
      setError("Vui lòng tạo ít nhất một ví trước");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const amountMinor = parseMoneyInput(amountInput, selectedWallet.currency);
      const occurredAt =
        editing && editing.occurred_local_date === localDate
          ? editing.occurred_at
          : new Date().toISOString();

      await saveTransaction({
        id: editing?.id,
        wallet_id: selectedWallet.id,
        to_wallet_id: type === "transfer" ? toWalletId : null,
        category_id: type === "transfer" ? null : categoryId,
        type,
        amount_minor: amountMinor,
        occurred_at: occurredAt,
        occurred_local_date: localDate.trim(),
        note,
      });
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!editing) return;
    setSubmitting(true);
    try {
      await deleteTransaction(editing.id);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={[styles.safe, { backgroundColor: t.background }]}>
        <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
          <Text style={[styles.modalTitle, { color: t.textPrimary }]}>
            {editing ? "Sửa giao dịch" : "Thêm giao dịch"}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Đóng"
            onPress={onClose}
            style={styles.closeBtn}
          >
            <Ionicons name="close" size={24} color={t.textPrimary} />
          </Pressable>
        </View>

        <KeyboardAvoidingView
          style={styles.safe}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <View style={styles.chipRow}>
              {TX_TYPES.map((item) => {
                const active = type === item.key;
                return (
                  <Pressable
                    key={item.key}
                    accessibilityRole="button"
                    accessibilityLabel={item.label}
                    onPress={() => {
                      setType(item.key);
                      setCategoryId(null);
                    }}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? t.accent : t.surfaceMuted,
                        borderColor: active ? t.accent : t.border,
                      },
                    ]}
                  >
                    <Text style={{ color: active ? "#FFFFFF" : t.textPrimary, fontWeight: "600" }}>
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <FormField
              label={`Số tiền (${selectedWallet?.currency ?? "VND"})`}
              testID="input-tx-amount"
              value={amountInput}
              onChangeText={setAmountInput}
              keyboardType="decimal-pad"
              placeholder={selectedWallet?.currency === "USD" ? "19.99" : "50000"}
            />

            <View style={styles.section}>
              <Text style={[styles.sectionLabel, { color: t.textSecondary }]}>
                {type === "transfer" ? "Ví nguồn" : "Ví"}
              </Text>
              <View style={styles.chipRow}>
                {activeWallets.map((w) => {
                  const active = w.id === walletId;
                  return (
                    <Pressable
                      key={w.id}
                      accessibilityRole="button"
                      accessibilityLabel={`Chọn ví ${w.name}`}
                      onPress={() => setWalletId(w.id)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? t.accent : t.surfaceMuted,
                          borderColor: active ? t.accent : t.border,
                        },
                      ]}
                    >
                      <Text style={{ color: active ? "#FFFFFF" : t.textPrimary }}>
                        {w.name} ({formatMoney(w.balance_minor, w.currency)})
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {type === "transfer" ? (
              <View style={styles.section}>
                <Text style={[styles.sectionLabel, { color: t.textSecondary }]}>Ví đích</Text>
                <View style={styles.chipRow}>
                  {sameCurrencyTargets.length === 0 ? (
                    <Text style={{ color: t.textSecondary }}>
                      Cần ít nhất 2 ví cùng loại tiền tệ để chuyển ví.
                    </Text>
                  ) : (
                    sameCurrencyTargets.map((w) => {
                      const active = w.id === toWalletId;
                      return (
                        <Pressable
                          key={w.id}
                          accessibilityRole="button"
                          accessibilityLabel={`Ví đích ${w.name}`}
                          onPress={() => setToWalletId(w.id)}
                          style={[
                            styles.chip,
                            {
                              backgroundColor: active ? t.transfer : t.surfaceMuted,
                              borderColor: active ? t.transfer : t.border,
                            },
                          ]}
                        >
                          <Text style={{ color: active ? "#FFFFFF" : t.textPrimary }}>
                            {w.name}
                          </Text>
                        </Pressable>
                      );
                    })
                  )}
                </View>
              </View>
            ) : (
              <View style={styles.section}>
                <Text style={[styles.sectionLabel, { color: t.textSecondary }]}>Danh mục</Text>
                <View style={styles.chipRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Chưa phân loại"
                    onPress={() => setCategoryId(null)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: categoryId === null ? t.accent : t.surfaceMuted,
                        borderColor: categoryId === null ? t.accent : t.border,
                      },
                    ]}
                  >
                    <Text style={{ color: categoryId === null ? "#FFFFFF" : t.textPrimary }}>
                      Chưa phân loại
                    </Text>
                  </Pressable>
                  {parentCategories.map((parent) => {
                    const children = filteredCategories.filter((c) => c.parent_id === parent.id);
                    const parentActive = categoryId === parent.id;
                    return (
                      <View key={parent.id} style={styles.catGroup}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`Danh mục ${parent.name}`}
                          onPress={() => setCategoryId(parent.id)}
                          style={[
                            styles.chip,
                            {
                              backgroundColor: parentActive ? t.accent : t.surfaceMuted,
                              borderColor: parentActive ? t.accent : t.border,
                            },
                          ]}
                        >
                          <Text style={{ color: parentActive ? "#FFFFFF" : t.textPrimary }}>
                            {parent.name}
                          </Text>
                        </Pressable>
                        {children.map((child) => {
                          const childActive = categoryId === child.id;
                          return (
                            <Pressable
                              key={child.id}
                              accessibilityRole="button"
                              accessibilityLabel={`Danh mục con ${child.name}`}
                              onPress={() => setCategoryId(child.id)}
                              style={[
                                styles.chip,
                                {
                                  backgroundColor: childActive ? t.accent : t.surface,
                                  borderColor: childActive ? t.accent : t.border,
                                },
                              ]}
                            >
                              <Text style={{ color: childActive ? "#FFFFFF" : t.textSecondary }}>
                                ↳ {child.name}
                              </Text>
                            </Pressable>
                          );
                        })}
                      </View>
                    );
                  })}
                </View>
              </View>
            )}

            <FormField
              label="Ngày giao dịch (YYYY-MM-DD)"
              value={localDate}
              onChangeText={setLocalDate}
              placeholder="2026-12-06"
            />

            <FormField
              label="Ghi chú"
              testID="input-tx-note"
              value={note}
              onChangeText={setNote}
              placeholder="Cà phê sáng..."
              returnKeyType="done"
              onSubmitEditing={() => Keyboard.dismiss()}
            />

            {error ? <Text style={[styles.errorBanner, { color: t.expense }]}>{error}</Text> : null}

            <PrimaryButton
              label={submitting ? "Đang lưu..." : "Lưu giao dịch"}
              icon="checkmark-outline"
              testID="btn-save-tx"
              disabled={submitting}
              onPress={() => void handleSave()}
            />

            {editing ? (
              <PrimaryButton
                label="Xóa giao dịch"
                icon="trash-outline"
                variant="danger"
                disabled={submitting}
                onPress={() => void handleDelete()}
              />
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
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
  body: { padding: spacing.lg, gap: spacing.md, paddingBottom: 72 },
  section: { gap: spacing.xs },
  sectionLabel: { fontSize: 13, fontWeight: "600" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  catGroup: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  chip: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  errorBanner: { fontSize: 13, fontWeight: "600" },
});
