import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { getSecureStore } from "../db/client";
import { createAppLockController, type AppLockController, type AppLockState } from "./app-lock";

let singleton: AppLockController | null = null;
let appStateSubscribed = false;

export function getAppLock(): AppLockController {
  if (!singleton) {
    singleton = createAppLockController({
      secureStore: getSecureStore(),
    });
  }
  if (!appStateSubscribed) {
    appStateSubscribed = true;
    AppState.addEventListener("change", (nextState) => {
      singleton?.onAppStateChange(nextState);
    });
  }
  return singleton;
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
