import { create } from "zustand";
import { currentPeriod, type TransactionType } from "../domain";
import type { SyncStatus } from "../sync/types";

interface UiState {
  selectedPeriod: string;
  txFilterType: TransactionType | "all";
  txWalletId: string | null;
  txSearch: string;
  syncStatus: SyncStatus;
  syncUserEmail: string | null;
  pendingAuthChoiceUserId: string | null;
  syncError: string | null;
  setSelectedPeriod: (period: string) => void;
  setTxFilterType: (type: TransactionType | "all") => void;
  setTxWalletId: (walletId: string | null) => void;
  setTxSearch: (search: string) => void;
  setSyncStatus: (status: SyncStatus) => void;
  setSyncUserEmail: (email: string | null) => void;
  setPendingAuthChoiceUserId: (userId: string | null) => void;
  setSyncError: (error: string | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  selectedPeriod: currentPeriod(),
  txFilterType: "all",
  txWalletId: null,
  txSearch: "",
  syncStatus: "idle",
  syncUserEmail: null,
  pendingAuthChoiceUserId: null,
  syncError: null,
  setSelectedPeriod: (selectedPeriod) => set({ selectedPeriod }),
  setTxFilterType: (txFilterType) => set({ txFilterType }),
  setTxWalletId: (txWalletId) => set({ txWalletId }),
  setTxSearch: (txSearch) => set({ txSearch }),
  setSyncStatus: (syncStatus) => set({ syncStatus }),
  setSyncUserEmail: (syncUserEmail) => set({ syncUserEmail }),
  setPendingAuthChoiceUserId: (pendingAuthChoiceUserId) => set({ pendingAuthChoiceUserId }),
  setSyncError: (syncError) => set({ syncError }),
}));
