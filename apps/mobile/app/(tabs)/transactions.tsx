import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  listCategories,
  listTransactionsPage,
  listWalletBalances,
  type TransactionCursor,
  type TransactionRow,
} from "../../src/db/queries";
import { formatMoney, type TransactionType } from "../../src/domain";
import { useDbQuery } from "../../src/features/shared/useDbQuery";
import { TransactionFormModal } from "../../src/features/transactions/components/TransactionFormModal";
import { useUiStore } from "../../src/store/ui-store";
import { getRuntime } from "../../src/sync/runtime";
import {
  Card,
  EmptyState,
  FormField,
  PrimaryButton,
  ScreenContainer,
} from "../../src/ui/components";
import { radius, spacing, useTheme } from "../../src/ui/theme";

const FILTER_OPTIONS: readonly { key: TransactionType | "all"; label: string }[] = [
  { key: "all", label: "Tất cả" },
  { key: "expense", label: "Chi" },
  { key: "income", label: "Thu" },
  { key: "transfer", label: "Chuyển ví" },
];

export default function TransactionsScreen() {
  const t = useTheme();
  const txFilterType = useUiStore((s) => s.txFilterType);
  const txWalletId = useUiStore((s) => s.txWalletId);
  const txSearch = useUiStore((s) => s.txSearch);
  const setTxFilterType = useUiStore((s) => s.setTxFilterType);
  const setTxWalletId = useUiStore((s) => s.setTxWalletId);
  const setTxSearch = useUiStore((s) => s.setTxSearch);

  const [modalVisible, setModalVisible] = useState(false);
  const [editing, setEditing] = useState<TransactionRow | null>(null);
  const [extraItems, setExtraItems] = useState<TransactionRow[]>([]);
  const [extraCursor, setExtraCursor] = useState<TransactionCursor | null>(null);
  const [extraHasMore, setExtraHasMore] = useState<boolean | null>(null);

  const walletsQuery = useDbQuery(
    (db) => listWalletBalances(db, { includeArchived: true }),
    [],
    [],
    ["wallet", "transaction"],
  );
  const categoriesQuery = useDbQuery((db) => listCategories(db), [], [], ["category"]);
  const firstPageQuery = useDbQuery(
    (db) =>
      listTransactionsPage(db, {
        type: txFilterType,
        walletId: txWalletId ?? undefined,
        search: txSearch,
        limit: 30,
      }),
    { items: [], nextCursor: null, hasMore: false },
    [txFilterType, txWalletId, txSearch],
    ["transaction", "wallet", "category"],
  );

  useEffect(() => {
    setExtraItems([]);
    setExtraCursor(null);
    setExtraHasMore(null);
  }, [firstPageQuery.data]);

  const items = [...firstPageQuery.data.items, ...extraItems];
  const hasMore = extraHasMore ?? firstPageQuery.data.hasMore;
  const cursor = extraHasMore !== null ? extraCursor : firstPageQuery.data.nextCursor;

  const loadMore = async () => {
    if (!cursor) return;
    const next = await listTransactionsPage(getRuntime().db, {
      type: txFilterType,
      walletId: txWalletId ?? undefined,
      search: txSearch,
      cursor,
      limit: 30,
    });
    setExtraItems((prev) => [...prev, ...next.items]);
    setExtraCursor(next.nextCursor);
    setExtraHasMore(next.hasMore);
  };

  return (
    <ScreenContainer
      title="Giao dịch"
      rightAction={
        <PrimaryButton
          testID="btn-add-tx"
          label="Thêm"
          icon="add"
          onPress={() => {
            setEditing(null);
            setModalVisible(true);
          }}
        />
      }
    >
      <FormField
        label="Tìm theo ghi chú"
        value={txSearch}
        onChangeText={setTxSearch}
        placeholder="Nhập từ khóa ghi chú..."
      />

      <View style={styles.chipRow}>
        {FILTER_OPTIONS.map((opt) => {
          const active = txFilterType === opt.key;
          return (
            <Pressable
              key={opt.key}
              accessibilityRole="button"
              accessibilityLabel={`Lọc ${opt.label}`}
              onPress={() => setTxFilterType(opt.key)}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? t.accent : t.surface,
                  borderColor: active ? t.accent : t.border,
                },
              ]}
            >
              <Text style={{ color: active ? "#FFFFFF" : t.textPrimary, fontWeight: "600" }}>
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {walletsQuery.data.length > 1 ? (
        <View style={styles.chipRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Tất cả ví"
            onPress={() => setTxWalletId(null)}
            style={[
              styles.chip,
              {
                backgroundColor: txWalletId === null ? t.accent : t.surface,
                borderColor: txWalletId === null ? t.accent : t.border,
              },
            ]}
          >
            <Text style={{ color: txWalletId === null ? "#FFFFFF" : t.textPrimary }}>Mọi ví</Text>
          </Pressable>
          {walletsQuery.data.map((w) => {
            const active = txWalletId === w.id;
            return (
              <Pressable
                key={w.id}
                accessibilityRole="button"
                accessibilityLabel={`Ví ${w.name}`}
                onPress={() => setTxWalletId(w.id)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? t.accent : t.surface,
                    borderColor: active ? t.accent : t.border,
                  },
                ]}
              >
                <Text style={{ color: active ? "#FFFFFF" : t.textPrimary }}>{w.name}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          icon="receipt-outline"
          title="Chưa có giao dịch phù hợp"
          hint="Nhấn Thêm để ghi giao dịch thu, chi hoặc chuyển ví khi offline."
        />
      ) : (
        items.map((item) => {
          const amountColor =
            item.type === "income" ? t.income : item.type === "expense" ? t.expense : t.transfer;
          const prefix = item.type === "income" ? "+" : item.type === "expense" ? "-" : "⇄ ";
          const title =
            item.type === "transfer"
              ? `${item.wallet_name} → ${item.to_wallet_name ?? "Ví đích"}`
              : (item.category_name ?? "Chưa phân loại");

          return (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`Mở giao dịch ${title}`}
              onPress={() => {
                setEditing(item);
                setModalVisible(true);
              }}
            >
              <Card gap={4}>
                <View style={styles.txRow}>
                  <View style={styles.txInfo}>
                    <Text style={[styles.txTitle, { color: t.textPrimary }]}>{title}</Text>
                    <Text style={[styles.txMeta, { color: t.textSecondary }]}>
                      {item.occurred_local_date} · {item.wallet_name}
                      {item.note ? ` · ${item.note}` : ""}
                    </Text>
                  </View>
                  <Text style={[styles.txAmount, { color: amountColor }]}>
                    {prefix}
                    {formatMoney(item.amount_minor, item.wallet_currency)}
                  </Text>
                </View>
              </Card>
            </Pressable>
          );
        })
      )}

      {hasMore ? (
        <PrimaryButton
          label="Tải thêm giao dịch"
          variant="secondary"
          onPress={() => void loadMore()}
        />
      ) : null}

      <TransactionFormModal
        visible={modalVisible}
        editing={editing}
        wallets={walletsQuery.data}
        categories={categoriesQuery.data}
        onClose={() => setModalVisible(false)}
      />
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  txRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: 12 },
  txInfo: { flex: 1, gap: 2 },
  txTitle: { fontSize: 15, fontWeight: "600" },
  txMeta: { fontSize: 12 },
  txAmount: { fontSize: 15, fontWeight: "700", fontVariant: ["tabular-nums"] },
});
