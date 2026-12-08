import type { SecureStoreAdapter } from "../db/types";

export const PRIVACY_SCREEN_ENABLED_KEY = "expense_tracker_privacy_screen_enabled";
const SCREEN_CAPTURE_KEY = "app-privacy";

export interface PrivacyScreenState {
  initialized: boolean;
  enabled: boolean;
  obscured: boolean;
}

export interface ScreenCaptureAdapter {
  setPreventScreenCapture(prevent: boolean): Promise<void>;
}

export function createExpoScreenCaptureAdapter(platformOs: string): ScreenCaptureAdapter {
  return {
    async setPreventScreenCapture(prevent: boolean): Promise<void> {
      if (platformOs !== "android") return;
      try {
        const ScreenCapture = await import("expo-screen-capture");
        if (prevent) {
          await ScreenCapture.preventScreenCaptureAsync(SCREEN_CAPTURE_KEY);
        } else {
          await ScreenCapture.allowScreenCaptureAsync(SCREEN_CAPTURE_KEY);
        }
      } catch {
        // Bỏ qua trong môi trường test / web không hỗ trợ native module
      }
    },
  };
}

export interface PrivacyScreenController {
  getState(): PrivacyScreenState;
  subscribe(listener: (state: PrivacyScreenState) => void): () => void;
  init(): Promise<PrivacyScreenState>;
  setEnabled(enabled: boolean): Promise<void>;
  onAppStateChange(nextState: string): void;
}

export function createPrivacyScreenController(deps: {
  secureStore: SecureStoreAdapter;
  platformOs: string;
  screenCapture?: ScreenCaptureAdapter;
}): PrivacyScreenController {
  const {
    secureStore,
    platformOs,
    screenCapture = createExpoScreenCaptureAdapter(platformOs),
  } = deps;
  const listeners = new Set<(state: PrivacyScreenState) => void>();

  let state: PrivacyScreenState = {
    initialized: false,
    enabled: false,
    obscured: false,
  };

  const update = (patch: Partial<PrivacyScreenState>): PrivacyScreenState => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
    return state;
  };

  return {
    getState: () => state,

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async init() {
      const enabled = (await secureStore.getItemAsync(PRIVACY_SCREEN_ENABLED_KEY)) === "1";
      await screenCapture.setPreventScreenCapture(enabled);
      return update({
        initialized: true,
        enabled,
        obscured: false,
      });
    },

    async setEnabled(enabled: boolean) {
      if (enabled) {
        await secureStore.setItemAsync(PRIVACY_SCREEN_ENABLED_KEY, "1");
      } else {
        await secureStore.deleteItemAsync(PRIVACY_SCREEN_ENABLED_KEY);
      }
      await screenCapture.setPreventScreenCapture(enabled);
      update({
        enabled,
        obscured: enabled ? state.obscured : false,
      });
    },

    onAppStateChange(nextState: string) {
      if (!state.enabled || platformOs !== "ios") {
        if (state.obscured) {
          update({ obscured: false });
        }
        return;
      }
      if (nextState === "inactive" || nextState === "background") {
        if (!state.obscured) {
          update({ obscured: true });
        }
        return;
      }
      if (nextState === "active" && state.obscured) {
        update({ obscured: false });
      }
    },
  };
}
