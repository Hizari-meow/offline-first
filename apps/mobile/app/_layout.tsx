import "react-native-get-random-values";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { bootstrapLocalApp } from "../src/sync/runtime";
import { PrimaryButton } from "../src/ui/components";
import { useTheme } from "../src/ui/theme";

export default function RootLayout() {
  const t = useTheme();
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setBootError(null);
    bootstrapLocalApp()
      .then(() => {
        if (alive) setReady(true);
      })
      .catch((err: unknown) => {
        if (alive) setBootError((err as Error).message);
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  return (
    <SafeAreaProvider>
      {bootError ? (
        <View style={[styles.center, { backgroundColor: t.background }]}>
          <Text style={[styles.title, { color: t.expense }]}>Không thể mở cơ sở dữ liệu</Text>
          <Text style={[styles.subtitle, { color: t.textSecondary }]}>{bootError}</Text>
          <PrimaryButton label="Thử lại" onPress={() => setAttempt((a) => a + 1)} />
        </View>
      ) : !ready ? (
        <View style={[styles.center, { backgroundColor: t.background }]}>
          <ActivityIndicator size="large" color={t.accent} />
          <Text style={[styles.subtitle, { color: t.textSecondary }]}>
            Đang khởi tạo dữ liệu offline...
          </Text>
        </View>
      ) : (
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="(tabs)" />
        </Stack>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
    gap: 12,
  },
  title: { fontSize: 17, fontWeight: "700" },
  subtitle: { fontSize: 14, textAlign: "center" },
});
