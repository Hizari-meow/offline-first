import { useColorScheme } from "react-native";

export interface ThemeTokens {
  isDark: boolean;
  background: string;
  surface: string;
  surfaceMuted: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  accent: string;
  onAccent: string;
  income: string;
  expense: string;
  transfer: string;
  warning: string;
  dangerBg: string;
  warningBg: string;
  okBg: string;
}

const LIGHT_TOKENS: ThemeTokens = {
  isDark: false,
  background: "#F8FAFC",
  surface: "#FFFFFF",
  surfaceMuted: "#F1F5F9",
  border: "#CBD5E1",
  textPrimary: "#0F172A",
  textSecondary: "#475569",
  accent: "#0F766E",
  onAccent: "#FFFFFF",
  income: "#047857",
  expense: "#BE123C",
  transfer: "#0369A1",
  warning: "#B45309",
  dangerBg: "#FFE4E6",
  warningBg: "#FEF3C7",
  okBg: "#D1FAE5",
};

const DARK_TOKENS: ThemeTokens = {
  isDark: true,
  background: "#0B1120",
  surface: "#1E293B",
  surfaceMuted: "#334155",
  border: "#475569",
  textPrimary: "#F8FAFC",
  textSecondary: "#CBD5E1",
  accent: "#14B8A6",
  onAccent: "#042F2E",
  income: "#34D399",
  expense: "#FB7185",
  transfer: "#38BDF8",
  warning: "#FBBF24",
  dangerBg: "#4C0519",
  warningBg: "#451A03",
  okBg: "#064E3B",
};

export function useTheme(): ThemeTokens {
  const scheme = useColorScheme();
  return scheme === "dark" ? DARK_TOKENS : LIGHT_TOKENS;
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
} as const;

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
} as const;
