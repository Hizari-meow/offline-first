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
import {
  getMonthlyOverview,
  getOutboxSummary,
  listBudgetProgress,
  listCategories,
  listWalletBalances,
  summarizeBalancesByCurrency,
  type WalletBalance,
} from "../../src/db/queries";
import {
  formatBudgetRemainingLabel,
  formatMoney,
  parseMoneyInput,
  summarizeBudgetAlerts,
} from "../../src/domain";
import { useDbQuery } from "../../src/features/shared/useDbQuery";
import { TransactionFormModal } from "../../src/features/transactions/components/TransactionFormModal";
import { saveWallet, setWalletArchived } from "../../src/features/wallets/actions";
import { useUiStore } from "../../src/store/ui-store";
import { describeSyncStatus } from "../../src/sync/status-label";
import {
  Card,
  EmptyState,
  FormField,
  PeriodStepper,
  PrimaryButton,
  ScreenContainer,
} from "../../src/ui/components";
import { radius, spacing, useTheme } from "../../src/ui/theme";

export default function OverviewScreen() {
  const t = useTheme();
  const selectedPeriod = useUiStore((s) => s.selectedPeriod);
  const setSelectedPeriod = useUiStore((s) => s.setSelectedPeriod);
  const syncStatus = useUiStore((s) => s.syncStatus);
  const syncUserEmail = useUiStore((s) => s.syncUserEmail);

  const [showArchived, setShowArchived] = useState(false);
  const [txModalVisible, setTxModalVisible] = useState(false);
  const [walletModalVisible, setWalletModalVisible] = useState(false);
  const [editingWallet, setEditingWallet] = useState<WalletBalance | null>(null);
  const [walletName, setWalletName] = useState("");
  const [walletCurrency, setWalletCurrency] = useState("VND");
  const [walletOpening, setWalletOpening] = useState("0");
  const [walletError, setWalletError] = useState<string | null>(null);

  const walletsQuery = useDbQuery(
    (db) => listWalletBalances(db, { includeArchived: true }),
    [],
    [],
    ["wallet", "transaction"],
  );
  const categoriesQuery = useDbQuery((db) => listCategories(db), [], [], ["category"]);
  const overviewQuery = useDbQuery(
    (db) => getMonthlyOverview(db, selectedPeriod),
    { income_minor: 0, expense_minor: 0, net_minor: 0 },
    [selectedPeriod],
    ["transaction"],
  );
  const budgetsQuery = useDbQuery(
    (db) => listBudgetProgress(db, selectedPeriod),
    [],
    [selectedPeriod],
    ["budget", "transaction", "category"],
  );
  const outboxQuery = useDbQuery(
    (db) => getOutboxSummary(db),
    { pending: 0, sending: 0, failed: 0 },
    [],
    ["wallet", "category", "transaction", "budget"],
  );
  const budgetAlerts = summarizeBudgetAlerts(budgetsQuery.data);
  const syncBadgeLabel = describeSyncStatus({
    syncUserEmail,
    syncStatus,
    ...outboxQuery.data,
  });

  const visibleWallets = walletsQuery.data.filter(
    (w) => showArchived || !w.archived || w.balance_minor !== 0,
  );
  const totals = summarizeBalancesByCurrency(walletsQuery.data);

  const openWalletModal = (wallet: WalletBalance | null) => {
    setEditingWallet(wallet);
    setWalletName(wallet?.name ?? "");
    setWalletCurrency(wallet?.currency ?? "VND");
    setWalletOpening(wallet ? String(wallet.opening_balance_minor) : "0");
    setWalletError(null);
    setWalletModalVisible(true);
  };

  const handleSaveWallet = async () => {
    setWalletError(null);
    try {
      const openingMinor = parseMoneyInput(walletOpening, walletCurrency, { allowZero: true });
      await saveWallet({
        id: editingWallet?.id,
        name: walletName,
        currency: walletCurrency,
        opening_balance_minor: openingMinor,
        archived: editingWallet?.archived ?? false,
      });
      setWalletModalVisible(false);
    } catch (err) {
      setWalletError((err as Error).message);
    }
  };

  return (
    <ScreenContainer
      title="Tổng quan & Ví"
      rightAction={
        <PrimaryButton
          label="Ghi nhanh"
          icon="add"
          testID="btn-quick-add"
          onPress={() => setTxModalVisible(true)}
        />
      }
    >
      <Card>
        <View style={styles.summaryRow}>
          <Text style={[styles.cardLabel, { color: t.textSecondary }]}>Tổng tài sản hiện có</Text>
          <Text
            testID="badge-overview-sync-status"
            style={[styles.smallLabel, { color: t.accent }]}
          >
            {syncBadgeLabel}
          </Text>
        </View>
        {totals.length === 0 ? (
          <Text style={[styles.bigAmount, { color: t.textPrimary }]}>0 ₫</Text>
        ) : (
          totals.map((item) => (
            <Text key={item.currency} style={[styles.bigAmount, { color: t.textPrimary }]}>
              {formatMoney(item.total_minor, item.currency)}
            </Text>
          ))
        )}
      </Card>

      <PeriodStepper period={selectedPeriod} onChange={setSelectedPeriod} />

      <Card>
        <Text style={[styles.cardLabel, { color: t.textSecondary }]}>
          Thu / Chi tháng {selectedPeriod}
        </Text>
        <View style={styles.summaryRow}>
          <View style={styles.summaryCell}>
            <Text style={[styles.smallLabel, { color: t.textSecondary }]}>Thu nhập</Text>
            <Text style={[styles.numValue, { color: t.income }]}>
              {formatMoney(overviewQuery.data.income_minor, "VND")}
            </Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={[styles.smallLabel, { color: t.textSecondary }]}>Chi tiêu</Text>
            <Text style={[styles.numValue, { color: t.expense }]}>
              {formatMoney(overviewQuery.data.expense_minor, "VND")}
            </Text>
          </View>
          <View style={styles.summaryCell}>
            <Text style={[styles.smallLabel, { color: t.textSecondary }]}>Còn lại</Text>
            <Text style={[styles.numValue, { color: t.textPrimary }]}>
              {formatMoney(overviewQuery.data.net_minor, "VND")}
            </Text>
          </View>
        </View>
      </Card>

      {budgetAlerts.overItems.length > 0 || budgetAlerts.warningItems.length > 0 ? (
        <Card>
          <Text testID="card-budget-alerts" style={[styles.cardLabel, { color: t.warning }]}>
            Cảnh báo ngân sách tháng {selectedPeriod}
          </Text>
          {budgetAlerts.overItems.map((b) => (
            <Text key={b.id} style={{ color: t.expense, fontSize: 13, fontWeight: "600" }}>
              • Vượt hạn mức {b.category_name}:{" "}
              {formatBudgetRemainingLabel(b.remaining_minor, "VND")} ({b.percent_used}%)
            </Text>
          ))}
          {budgetAlerts.warningItems.map((b) => (
            <Text key={b.id} style={{ color: t.warning, fontSize: 13, fontWeight: "600" }}>
              • Sắp vượt {b.category_name}: {formatBudgetRemainingLabel(b.remaining_minor, "VND")} (
              {b.percent_used}%)
            </Text>
          ))}
        </Card>
      ) : null}

      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>Danh sách ví</Text>
        <View style={styles.sectionActions}>
          <Pressable
            testID="btn-toggle-archived-wallets"
            accessibilityRole="button"
            accessibilityLabel="Bật tắt ví đã lưu trữ"
            onPress={() => setShowArchived((v) => !v)}
            style={styles.textBtn}
          >
            <Text style={{ color: t.accent, fontWeight: "600" }}>
              {showArchived ? "Ẩn lưu trữ" : "Xem lưu trữ"}
            </Text>
          </Pressable>
          <PrimaryButton
            testID="btn-open-wallet-modal"
            label="Thêm ví"
            icon="add-circle-outline"
            variant="secondary"
            onPress={() => openWalletModal(null)}
          />
        </View>
      </View>

      {visibleWallets.length === 0 ? (
        <EmptyState
          icon="wallet-outline"
          title="Chưa có ví nào"
          hint="Nhấn Thêm ví để bắt đầu ghi giao dịch offline."
        />
      ) : (
        visibleWallets.map((w) => (
          <Card key={w.id}>
            <View style={styles.walletRow}>
              <View style={styles.walletInfo}>
                <Text style={[styles.walletName, { color: t.textPrimary }]}>
                  {w.name} {w.archived ? "(Đã lưu trữ)" : ""}
                </Text>
                <Text style={[styles.walletMeta, { color: t.textSecondary }]}>{w.currency}</Text>
              </View>
              <Text style={[styles.walletBalance, { color: t.textPrimary }]}>
                {formatMoney(w.balance_minor, w.currency)}
              </Text>
            </View>
            <View style={styles.walletBtnRow}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Sửa ví ${w.name}`}
                onPress={() => openWalletModal(w)}
                style={[styles.miniBtn, { borderColor: t.border }]}
              >
                <Ionicons name="create-outline" size={16} color={t.textPrimary} />
                <Text style={{ color: t.textPrimary }}>Sửa</Text>
              </Pressable>
              <Pressable
                testID={`btn-archive-wallet-${w.name}`}
                accessibilityRole="button"
                accessibilityLabel={w.archived ? `Khôi phục ${w.name}` : `Lưu trữ ${w.name}`}
                onPress={() => void setWalletArchived(w.id, !w.archived)}
                style={[styles.miniBtn, { borderColor: t.border }]}
              >
                <Ionicons name="archive-outline" size={16} color={t.textPrimary} />
                <Text style={{ color: t.textPrimary }}>{w.archived ? "Khôi phục" : "Lưu trữ"}</Text>
              </Pressable>
            </View>
          </Card>
        ))
      )}

      <Modal
        visible={walletModalVisible}
        animationType="slide"
        onRequestClose={() => setWalletModalVisible(false)}
      >
        <SafeAreaView style={[styles.modalSafe, { backgroundColor: t.background }]}>
          <View style={[styles.modalHeader, { borderBottomColor: t.border }]}>
            <Text style={[styles.modalTitle, { color: t.textPrimary }]}>
              {editingWallet ? "Sửa ví" : "Thêm ví mới"}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Đóng"
              onPress={() => setWalletModalVisible(false)}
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
              <FormField
                testID="input-wallet-name"
                label="Tên ví"
                value={walletName}
                onChangeText={setWalletName}
                placeholder="Ví ngân hàng"
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
              />
              <FormField
                testID="input-wallet-currency"
                label="Mã tiền tệ (3 ký tự)"
                value={walletCurrency}
                onChangeText={setWalletCurrency}
                autoCapitalize="characters"
                maxLength={3}
                placeholder="VND"
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
              />
              <FormField
                testID="input-wallet-opening"
                label="Số dư đầu kỳ"
                value={walletOpening}
                onChangeText={setWalletOpening}
                keyboardType="decimal-pad"
                placeholder="0"
                returnKeyType="done"
                onSubmitEditing={() => Keyboard.dismiss()}
              />
              {walletError ? (
                <Text style={{ color: t.expense, fontWeight: "600" }}>{walletError}</Text>
              ) : null}
              <PrimaryButton
                testID="btn-save-wallet"
                label="Lưu ví"
                icon="checkmark-outline"
                onPress={() => void handleSaveWallet()}
              />
            </ScrollView>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

      <TransactionFormModal
        visible={txModalVisible}
        editing={null}
        wallets={walletsQuery.data}
        categories={categoriesQuery.data}
        onClose={() => setTxModalVisible(false)}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  cardLabel: { fontSize: 13, fontWeight: "600" },
  bigAmount: { fontSize: 28, fontWeight: "700", fontVariant: ["tabular-nums"] },
  summaryRow: { flexDirection: "row", justifyContent: "space-between", gap: spacing.sm },
  summaryCell: { flex: 1, gap: 2 },
  smallLabel: { fontSize: 12 },
  numValue: { fontSize: 15, fontWeight: "700", fontVariant: ["tabular-nums"] },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  sectionTitle: { fontSize: 17, fontWeight: "700" },
  sectionActions: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  textBtn: { minHeight: 44, justifyContent: "center", paddingHorizontal: spacing.sm },
  walletRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  walletInfo: { gap: 2 },
  walletName: { fontSize: 16, fontWeight: "600" },
  walletMeta: { fontSize: 12 },
  walletBalance: { fontSize: 16, fontWeight: "700", fontVariant: ["tabular-nums"] },
  walletBtnRow: { flexDirection: "row", gap: spacing.sm, flexWrap: "wrap" },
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
});
