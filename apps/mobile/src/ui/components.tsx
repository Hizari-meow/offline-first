import { Ionicons } from "@expo/vector-icons";
import type { ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { shiftPeriod } from "../domain";
import { radius, spacing, useTheme } from "./theme";

export function ScreenContainer({
  title,
  rightAction,
  children,
}: {
  title: string;
  rightAction?: ReactNode;
  children: ReactNode;
}) {
  const t = useTheme();
  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: t.background }]} edges={["top"]}>
      <View style={[styles.header, { borderBottomColor: t.border }]}>
        <Text style={[styles.headerTitle, { color: t.textPrimary }]}>{title}</Text>
        {rightAction}
      </View>
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        {children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function Card({ children, gap = spacing.sm }: { children: ReactNode; gap?: number }) {
  const t = useTheme();
  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: t.surface,
          borderColor: t.border,
          gap,
        },
      ]}
    >
      {children}
    </View>
  );
}

export function PeriodStepper({
  period,
  onChange,
}: {
  period: string;
  onChange: (nextPeriod: string) => void;
}) {
  const t = useTheme();
  return (
    <View style={[styles.stepper, { backgroundColor: t.surface, borderColor: t.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Tháng trước"
        onPress={() => onChange(shiftPeriod(period, -1))}
        style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
      >
        <Ionicons name="chevron-back" size={20} color={t.textPrimary} />
      </Pressable>
      <Text style={[styles.stepperText, { color: t.textPrimary }]}>{period}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Tháng sau"
        onPress={() => onChange(shiftPeriod(period, 1))}
        style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
      >
        <Ionicons name="chevron-forward" size={20} color={t.textPrimary} />
      </Pressable>
    </View>
  );
}

export function PrimaryButton({
  label,
  onPress,
  icon,
  variant = "primary",
  disabled = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  icon?: keyof typeof Ionicons.glyphMap;
  variant?: "primary" | "secondary" | "danger";
  disabled?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  const bg = variant === "primary" ? t.accent : variant === "danger" ? t.expense : t.surfaceMuted;
  const fg = variant === "secondary" ? t.textPrimary : "#FFFFFF";

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, opacity: disabled ? 0.5 : pressed ? 0.8 : 1 },
      ]}
    >
      {icon ? <Ionicons name={icon} size={18} color={fg} /> : null}
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

export function FormField({
  label,
  error,
  ...inputProps
}: {
  label: string;
  error?: string | null;
} & TextInputProps) {
  const t = useTheme();
  return (
    <View style={styles.fieldWrap}>
      <Text style={[styles.fieldLabel, { color: t.textSecondary }]}>{label}</Text>
      <TextInput
        placeholderTextColor={t.textSecondary}
        accessibilityLabel={inputProps.accessibilityLabel ?? label}
        {...inputProps}
        style={[
          styles.input,
          {
            backgroundColor: t.surfaceMuted,
            color: t.textPrimary,
            borderColor: error ? t.expense : t.border,
          },
          inputProps.style,
        ]}
      />
      {error ? <Text style={[styles.errorText, { color: t.expense }]}>{error}</Text> : null}
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  hint,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  hint: string;
}) {
  const t = useTheme();
  return (
    <Card>
      <View style={styles.emptyWrap}>
        <Ionicons name={icon} size={28} color={t.textSecondary} />
        <Text style={[styles.emptyTitle, { color: t.textPrimary }]}>{title}</Text>
        <Text style={[styles.emptyHint, { color: t.textSecondary }]}>{hint}</Text>
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: "700",
  },
  scrollContent: {
    padding: spacing.lg,
    gap: spacing.md,
    paddingBottom: 32,
  },
  card: {
    borderRadius: radius.md,
    borderWidth: 1,
    padding: spacing.lg,
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: spacing.sm,
  },
  stepperText: {
    fontSize: 16,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  iconBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.65 },
  button: {
    minHeight: 44,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.sm,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  buttonText: {
    fontSize: 15,
    fontWeight: "600",
  },
  fieldWrap: { gap: spacing.xs },
  fieldLabel: { fontSize: 13, fontWeight: "600" },
  input: {
    minHeight: 44,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: 15,
  },
  errorText: { fontSize: 12, fontWeight: "500" },
  emptyWrap: { alignItems: "center", paddingVertical: spacing.lg, gap: spacing.xs },
  emptyTitle: { fontSize: 15, fontWeight: "600" },
  emptyHint: { fontSize: 13, textAlign: "center" },
});
