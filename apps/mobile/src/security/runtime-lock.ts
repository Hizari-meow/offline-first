import { useEffect, useState } from "react";
import { AppState, Platform } from "react-native";
import { getSecureStore } from "../db/client";
import { createAppLockController, type AppLockController, type AppLockState } from "./app-lock";
import {
  createPrivacyScreenController,
  type PrivacyScreenController,
  type PrivacyScreenState,
} from "./privacy-screen";

let lockSingleton: AppLockController | null = null;
let privacySingleton: PrivacyScreenController | null = null;
let appStateSubscribed = false;

function ensureAppStateSubscription() {
  if (appStateSubscribed) return;
  appStateSubscribed = true;
  AppState.addEventListener("change", (nextState) => {
    lockSingleton?.onAppStateChange(nextState);
    privacySingleton?.onAppStateChange(nextState);
  });
}

export function getAppLock(): AppLockController {
  if (!lockSingleton) {
    lockSingleton = createAppLockController({
      secureStore: getSecureStore(),
    });
  }
  ensureAppStateSubscription();
  return lockSingleton;
}

export function getPrivacyScreen(): PrivacyScreenController {
  if (!privacySingleton) {
    privacySingleton = createPrivacyScreenController({
      secureStore: getSecureStore(),
      platformOs: Platform.OS,
    });
  }
  ensureAppStateSubscription();
  return privacySingleton;
}

export function useAppLock(): AppLockState {
  const controller = getAppLock();
  const [state, setState] = useState<AppLockState>(() => controller.getState());

  useEffect(() => {
    setState(controller.getState());
    return controller.subscribe(setState);
  }, [controller]);

  return state;
}

export function usePrivacyScreen(): PrivacyScreenState {
  const controller = getPrivacyScreen();
  const [state, setState] = useState<PrivacyScreenState>(() => controller.getState());

  useEffect(() => {
    setState(controller.getState());
    return controller.subscribe(setState);
  }, [controller]);

  return state;
}
