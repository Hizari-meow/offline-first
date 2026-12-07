import "react-native-get-random-values";
import { Stack } from "expo-router";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { getAppLock, useAppLock } from "../src/security/runtime-lock";
import { bootstrapLocalApp } from "../src/sync/runtime";
import { FormField, PrimaryButton } from "../src/ui/components";
import { useTheme } from "../src/ui/theme";

function AppLockGate({ biometricAvailable }: { biometricAvailable: boolean }) {
  const t = useTheme();
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleUnlockPin = async () => {
    setError(null);
    Keyboard.dismiss();
    const ok = await getAppLock().unlockWithPin(pin.trim());
    if (!ok) {
      setError("Mã PIN không đúng");
      return;
    }
    setPin("");
  };

  const handleUnlockBiometric = async () => {
    setError(null);
    const ok = await getAppLock().unlockWithBiometrics();
    if (!ok) {
      setError("Xác thực sinh trắc học thất bại, vui lòng nhập PIN");
    }
  };

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      style={[styles.lockRoot, { backgroundColor: t.background }]}
    >
      <ScrollView contentContainerStyle={styles.lockScroll} keyboardShouldPersistTaps="handled">
        <View testID="screen-app-lock" collapsable={false} style={styles.lockCard}>
          <Text style={[styles.title, { color: t.textPrimary }]}>Ứng dụng đang khóa</Text>
          <Text style={[styles.subtitle, { color: t.textSecondary }]}>
            Nhập mã PIN để tiếp tục xem sổ thu chi.
          </Text>
          <FormField
            testID="input-unlock-pin"
            label="Mã PIN"
            value={pin}
            onChangeText={setPin}
            placeholder="4-8 chữ số"
            secureTextEntry
            keyboardType="number-pad"
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
            error={error}
          />
          <PrimaryButton
            testID="btn-unlock-pin"
            label="Mở khóa bằng PIN"
            icon="lock-open-outline"
            onPress={() => void handleUnlockPin()}
          />
          {biometricAvailable ? (
            <PrimaryButton
              testID="btn-unlock-biometric"
              label="Mở khóa sinh trắc học"
              variant="secondary"
              icon="finger-print-outline"
              onPress={() => void handleUnlockBiometric()}
            />
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

export default function RootLayout() {
  const t = useTheme();
  const lockState = useAppLock();
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setBootError(null);
    Promise.all([bootstrapLocalApp(), getAppLock().init()])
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

  const isLocked = lockState.enabled && lockState.locked;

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
        <View style={{ flex: 1 }}>
          <View style={{ flex: 1, display: isLocked ? "none" : "flex" }}>
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="(tabs)" />
            </Stack>
          </View>
          {isLocked ? <AppLockGate biometricAvailable={lockState.biometricAvailable} /> : null}
        </View>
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
  lockRoot: { flex: 1 },
  lockScroll: {
    flexGrow: 1,
    justifyContent: "center",
    padding: 24,
  },
  lockCard: {
    gap: 14,
    width: "100%",
    maxWidth: 400,
    alignSelf: "center",
  },
  title: { fontSize: 17, fontWeight: "700" },
  subtitle: { fontSize: 14, textAlign: "center" },
});
