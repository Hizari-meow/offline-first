import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  comparePeriodByCategory,
  getDailyExpenseTrend,
  getExpenseByCategory,
  getMonthlyOverview,
  getMonthlyProjection,
  getTopExpenses,
  getYearlyMonthlySeries,
} from "../../src/db/queries";
import {
  currentPeriod,
  formatMoney,
  monthBounds,
  toLocalDate,
  trailingDaysRange,
} from "../../src/domain";
import { useDbQuery } from "../../src/features/shared/useDbQuery";
import { useUiStore } from "../../src/store/ui-store";
import { Card, EmptyState, PeriodStepper, ScreenContainer } from "../../src/ui/components";
import { radius, spacing, useTheme } from "../../src/ui/theme";

export default function StatsScreen() {
  const t = useTheme();
  const selectedPeriod = useUiStore((s) => s.selectedPeriod);
  const setSelectedPeriod = useUiStore((s) => s.setSelectedPeriod);
  const [groupByParent, setGroupByParent] = useState(true);

  const { monthStart, nextMonthStart, daysInMonth } = monthBounds(selectedPeriod);
  const selectedYear = Number(selectedPeriod.slice(0, 4));
  const todayLocal = toLocalDate(new Date());
  const isCurrent = selectedPeriod === currentPeriod();
  const daysElapsed = isCurrent ? Number(todayLocal.slice(8, 10)) : daysInMonth;
  const trendRange = trailingDaysRange(todayLocal, 30);

  const overviewQuery = useDbQuery(
    (db) => getMonthlyOverview(db, selectedPeriod),
    { income_minor: 0, expense_minor: 0, net_minor: 0 },
    [selectedPeriod],
    ["transaction"],
  );
  const projectionQuery = useDbQuery(
    (db) => getMonthlyProjection(db, selectedPeriod, daysElapsed),
    { spent_so_far_minor: 0, avg_per_day_minor: 0, projected_minor: 0 },
    [selectedPeriod, daysElapsed],
    ["transaction"],
  );
  const categoryQuery = useDbQuery(
    (db) => getExpenseByCategory(db, monthStart, nextMonthStart, { groupByParent }),
    [],
    [monthStart, nextMonthStart, groupByParent],
    ["transaction", "category"],
  );
  const trendQuery = useDbQuery(
    (db) => getDailyExpenseTrend(db, trendRange.from, trendRange.to),
    [],
    [trendRange.from, trendRange.to],
    ["transaction"],
  );
  const compareQuery = useDbQuery(
    (db) => comparePeriodByCategory(db, selectedPeriod),
    [],
    [selectedPeriod],
    ["transaction", "category"],
  );
  const topQuery = useDbQuery(
    (db) => getTopExpenses(db, monthStart, nextMonthStart, 5),
    [],
    [monthStart, nextMonthStart],
    ["transaction", "category"],
  );
  const yearlyQuery = useDbQuery(
    (db) => getYearlyMonthlySeries(db, selectedYear),
    [],
    [selectedYear],
    ["transaction"],
  );

  const maxDaily = Math.max(1, ...trendQuery.data.map((d) => d.expense_minor));
  const maxYearly = Math.max(
    1,
    ...yearlyQuery.data.map((m) => Math.max(m.income_minor, m.expense_minor)),
  );
  const latestAvg7 = Math.round(trendQuery.data[trendQuery.data.length - 1]?.avg7_minor ?? 0);

  return (
    <ScreenContainer title="Thống kê">
      <PeriodStepper period={selectedPeriod} onChange={setSelectedPeriod} />

      <Card>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>
          Tổng quan tháng {selectedPeriod}
        </Text>
        <View style={styles.rowBetween}>
          <Text style={{ color: t.textSecondary }}>Thu nhập</Text>
          <Text style={[styles.num, { color: t.income }]}>
            {formatMoney(overviewQuery.data.income_minor, "VND")}
          </Text>
        </View>
        <View style={styles.rowBetween}>
          <Text style={{ color: t.textSecondary }}>Chi tiêu</Text>
          <Text style={[styles.num, { color: t.expense }]}>
            {formatMoney(overviewQuery.data.expense_minor, "VND")}
          </Text>
        </View>
        <View style={styles.rowBetween}>
          <Text style={{ color: t.textSecondary }}>Trung bình/ngày</Text>
          <Text style={[styles.num, { color: t.textPrimary }]}>
            {formatMoney(Math.round(projectionQuery.data.avg_per_day_minor), "VND")}
          </Text>
        </View>
        <View style={styles.rowBetween}>
          <Text style={{ color: t.textSecondary }}>Dự báo cuối tháng</Text>
          <Text style={[styles.num, { color: t.warning }]}>
            {formatMoney(projectionQuery.data.projected_minor, "VND")}
          </Text>
        </View>
      </Card>

      <Card>
        <View style={styles.rowBetween}>
          <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>Chi theo danh mục</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Đổi chế độ gộp danh mục cha"
            onPress={() => setGroupByParent((v) => !v)}
            style={[styles.toggleBtn, { borderColor: t.border, backgroundColor: t.surfaceMuted }]}
          >
            <Text style={{ color: t.textPrimary, fontSize: 12, fontWeight: "600" }}>
              {groupByParent ? "Đang gộp cha" : "Chi tiết"}
            </Text>
          </Pressable>
        </View>

        {categoryQuery.data.length === 0 ? (
          <Text style={{ color: t.textSecondary }}>Chưa có khoản chi trong tháng này.</Text>
        ) : (
          categoryQuery.data.map((slice) => (
            <View
              key={`${slice.category_id ?? "uncat"}-${slice.category_name}`}
              style={styles.barItem}
            >
              <View style={styles.rowBetween}>
                <Text style={{ color: t.textPrimary, fontWeight: "600" }}>
                  {slice.category_name} ({slice.percent}%)
                </Text>
                <Text style={[styles.num, { color: t.textPrimary }]}>
                  {formatMoney(slice.total_minor, "VND")}
                </Text>
              </View>
              <View style={[styles.track, { backgroundColor: t.surfaceMuted }]}>
                <View
                  style={[
                    styles.fill,
                    {
                      width: `${Math.min(100, Math.max(2, slice.percent))}%`,
                      backgroundColor: slice.color ?? t.accent,
                    },
                  ]}
                />
              </View>
            </View>
          ))
        )}
      </Card>

      <Card>
        <View style={styles.rowBetween}>
          <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>
            Xu hướng 12 tháng ({selectedYear})
          </Text>
          <View style={styles.legendRow}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: t.income }]} />
              <Text style={[styles.smallMeta, { color: t.textSecondary }]}>Thu</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: t.expense }]} />
              <Text style={[styles.smallMeta, { color: t.textSecondary }]}>Chi</Text>
            </View>
          </View>
        </View>
        <View testID="chart-yearly-monthly" collapsable={false} style={styles.yearlyRow}>
          {yearlyQuery.data.map((point) => {
            const monthNum = Number(point.month.slice(5, 7));
            const incHeight = Math.max(
              point.income_minor > 0 ? 4 : 2,
              Math.round((point.income_minor / maxYearly) * 72),
            );
            const expHeight = Math.max(
              point.expense_minor > 0 ? 4 : 2,
              Math.round((point.expense_minor / maxYearly) * 72),
            );
            return (
              <View key={point.month} style={styles.yearlyCol}>
                <View style={styles.yearlyBars}>
                  <View
                    style={[
                      styles.yearlyBar,
                      {
                        height: incHeight,
                        backgroundColor: point.income_minor > 0 ? t.income : t.surfaceMuted,
                      },
                    ]}
                  />
                  <View
                    style={[
                      styles.yearlyBar,
                      {
                        height: expHeight,
                        backgroundColor: point.expense_minor > 0 ? t.expense : t.surfaceMuted,
                      },
                    ]}
                  />
                </View>
                <Text style={[styles.yearlyLabel, { color: t.textSecondary }]}>T{monthNum}</Text>
              </View>
            );
          })}
        </View>
      </Card>

      <Card>
        <View style={styles.rowBetween}>
          <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>Xu hướng 30 ngày</Text>
          <Text style={[styles.smallMeta, { color: t.textSecondary }]}>
            TB 7 ngày: {formatMoney(latestAvg7, "VND")}
          </Text>
        </View>
        <View testID="chart-daily-trend" collapsable={false} style={styles.sparkRow}>
          {trendQuery.data.map((point) => {
            const heightPct = Math.round((point.expense_minor / maxDaily) * 100);
            return (
              <View key={point.day} style={styles.sparkCol}>
                <View
                  style={[
                    styles.sparkBar,
                    {
                      height: Math.max(3, Math.round((heightPct / 100) * 56)),
                      backgroundColor: point.expense_minor > 0 ? t.expense : t.surfaceMuted,
                    },
                  ]}
                />
              </View>
            );
          })}
        </View>
      </Card>

      <Card>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>So sánh tháng trước</Text>
        {compareQuery.data.length === 0 ? (
          <Text style={{ color: t.textSecondary }}>Không có dữ liệu so sánh.</Text>
        ) : (
          compareQuery.data.map((row) => (
            <View key={row.category_id ?? row.category_name} style={styles.rowBetween}>
              <Text style={{ color: t.textPrimary, flex: 1 }}>{row.category_name}</Text>
              <Text style={[styles.num, { color: t.textPrimary }]}>
                {formatMoney(row.current_minor, "VND")}
              </Text>
              <Text
                style={[
                  styles.deltaText,
                  {
                    color:
                      row.percent_change === null
                        ? t.textSecondary
                        : row.percent_change > 0
                          ? t.expense
                          : t.income,
                  },
                ]}
              >
                {row.percent_change === null
                  ? "Mới"
                  : `${row.percent_change > 0 ? "+" : ""}${row.percent_change}%`}
              </Text>
            </View>
          ))
        )}
      </Card>

      <Card>
        <Text style={[styles.sectionTitle, { color: t.textPrimary }]}>
          Top 5 khoản chi lớn nhất
        </Text>
        {topQuery.data.length === 0 ? (
          <EmptyState
            icon="analytics-outline"
            title="Chưa có dữ liệu"
            hint="Chưa có giao dịch chi tiêu trong tháng."
          />
        ) : (
          topQuery.data.map((item, idx) => (
            <View key={item.id} style={styles.rowBetween}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: t.textPrimary, fontWeight: "600" }}>
                  #{idx + 1} · {item.category_name}
                </Text>
                <Text style={[styles.smallMeta, { color: t.textSecondary }]}>
                  {item.occurred_local_date}
                  {item.note ? ` · ${item.note}` : ""}
                </Text>
              </View>
              <Text style={[styles.num, { color: t.expense }]}>
                {formatMoney(item.amount_minor, "VND")}
              </Text>
            </View>
          ))
        )}
      </Card>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  sectionTitle: { fontSize: 16, fontWeight: "700" },
  rowBetween: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  num: { fontSize: 14, fontWeight: "700", fontVariant: ["tabular-nums"] },
  smallMeta: { fontSize: 12 },
  toggleBtn: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    justifyContent: "center",
  },
  barItem: { gap: 4 },
  track: { height: 8, borderRadius: 4, overflow: "hidden" },
  fill: { height: 8, borderRadius: 4 },
  sparkRow: {
    height: 64,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 2,
    paddingTop: 8,
  },
  sparkCol: { flex: 1, alignItems: "center", justifyContent: "flex-end" },
  sparkBar: { width: "100%", borderRadius: 2 },
  legendRow: { flexDirection: "row", gap: 10, alignItems: "center" },
  legendItem: { flexDirection: "row", gap: 4, alignItems: "center" },
  legendDot: { width: 8, height: 8, borderRadius: 4 },
  yearlyRow: {
    height: 98,
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 4,
    paddingTop: 8,
  },
  yearlyCol: { flex: 1, alignItems: "center", justifyContent: "flex-end", gap: 4 },
  yearlyBars: { flexDirection: "row", alignItems: "flex-end", gap: 2, height: 72 },
  yearlyBar: { width: 6, borderRadius: 2 },
  yearlyLabel: { fontSize: 10, fontVariant: ["tabular-nums"] },
  deltaText: { minWidth: 56, textAlign: "right", fontSize: 12, fontWeight: "700" },
});
