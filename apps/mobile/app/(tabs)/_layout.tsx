import { Ionicons } from "@expo/vector-icons";
import { Tabs } from "expo-router";
import { useTheme } from "../../src/ui/theme";

function tabIcon(name: keyof typeof Ionicons.glyphMap, fallbackColor: string) {
  return ({ color, size }: { color: unknown; size: number }) => (
    <Ionicons name={name} size={size} color={typeof color === "string" ? color : fallbackColor} />
  );
}

export default function TabsLayout() {
  const t = useTheme();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: t.accent,
        tabBarInactiveTintColor: t.textSecondary,
        tabBarStyle: {
          backgroundColor: t.surface,
          borderTopColor: t.border,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: "Tổng quan",
          tabBarButtonTestID: "tab-overview",
          tabBarIcon: tabIcon("wallet-outline", t.textSecondary),
        }}
      />
      <Tabs.Screen
        name="transactions"
        options={{
          title: "Giao dịch",
          tabBarButtonTestID: "tab-transactions",
          tabBarIcon: tabIcon("swap-vertical-outline", t.textSecondary),
        }}
      />
      <Tabs.Screen
        name="stats"
        options={{
          title: "Thống kê",
          tabBarButtonTestID: "tab-stats",
          tabBarIcon: tabIcon("bar-chart-outline", t.textSecondary),
        }}
      />
      <Tabs.Screen
        name="budgets"
        options={{
          title: "Ngân sách",
          tabBarButtonTestID: "tab-budgets",
          tabBarIcon: tabIcon("pie-chart-outline", t.textSecondary),
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: "Danh mục",
          tabBarButtonTestID: "tab-settings",
          tabBarIcon: tabIcon("grid-outline", t.textSecondary),
        }}
      />
    </Tabs>
  );
}
