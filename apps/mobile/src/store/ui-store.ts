import { create } from "zustand";
import { currentPeriod, type TransactionType } from "../domain";

interface UiState {
  selectedPeriod: string;
  txFilterType: TransactionType | "all";
  txWalletId: string | null;
  txSearch: string;
  setSelectedPeriod: (period: string) => void;
  setTxFilterType: (type: TransactionType | "all") => void;
  setTxWalletId: (walletId: string | null) => void;
  setTxSearch: (search: string) => void;
}

export const useUiStore = create<UiState>((set) => ({
  selectedPeriod: currentPeriod(),
  txFilterType: "all",
  txWalletId: null,
  txSearch: "",
  setSelectedPeriod: (selectedPeriod) => set({ selectedPeriod }),
  setTxFilterType: (txFilterType) => set({ txFilterType }),
  setTxWalletId: (txWalletId) => set({ txWalletId }),
  setTxSearch: (txSearch) => set({ txSearch }),
}));
