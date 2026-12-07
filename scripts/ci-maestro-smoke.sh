#!/usr/bin/env bash
set -uo pipefail

mkdir -p .maestro-debug
ADB="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}/platform-tools/adb"

"$ADB" wait-for-device
for _ in $(seq 1 45); do
  if [ "$("$ADB" shell getprop sys.boot_completed | tr -d '\r')" = "1" ]; then
    break
  fi
  sleep 2
done

"$ADB" shell settings put secure anr_show_background 0 || true
sleep 10
"$ADB" shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS || true
"$ADB" shell input keyevent 82 || true
"$ADB" shell settings put global verifier_verify_adb_installs 0 || true

if ! "$ADB" install -r -t apps/mobile/android/app/build/outputs/apk/release/app-release.apk >.maestro-debug/adb-install.log 2>&1; then
  cat .maestro-debug/adb-install.log
  echo "::error::ADB_INSTALL_FAIL :: $(tr '\n' ' ' <.maestro-debug/adb-install.log | cut -c1-900)"
  exit 1
fi

export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
export PATH="$HOME/.maestro/bin:$PATH"

"$HOME/.maestro/bin/maestro" --version >.maestro-debug/maestro-version.txt 2>&1 || true

set +e
"$HOME/.maestro/bin/maestro" test --debug-output .maestro-debug --flatten-debug-output apps/mobile/.maestro/offline-smoke.yaml >.maestro-debug/maestro.log 2>&1
RC=$?
set -e

cat .maestro-debug/maestro.log

if [ "$RC" -ne 0 ]; then
  "$ADB" logcat -d -t 500 >.maestro-debug/logcat.txt || true
  "$ADB" exec-out screencap -p >.maestro-debug/screen.png || true
  "$ADB" shell uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1 || true
  "$ADB" shell cat /data/local/tmp/ui.xml >.maestro-debug/ui.xml 2>/dev/null || true
  cp -R "$HOME/.maestro/tests" .maestro-debug/tests 2>/dev/null || true
  UI_SUMMARY=$(python3 -c '
import re, sys
xml = open(".maestro-debug/ui.xml", errors="ignore").read() if __import__("os").path.exists(".maestro-debug/ui.xml") else ""
vals = [m for m in re.findall(r"(?:text|content-desc|resource-id)=\"([^\"]+)\"", xml) if m.strip()]
print(" | ".join(vals[:40]))
' 2>/dev/null || true)
  APP_LOG=$(grep -iE 'ReactNative|Expo|SQLite|SecureStore|expensetracker|AndroidRuntime|FATAL|chromium|libc' .maestro-debug/logcat.txt | tail -n 12 | tr '\n' ' ' | cut -c1-900 || true)
  FOCUS_WIN=$("$ADB" shell dumpsys window | grep -E 'mCurrentFocus|mFocusedApp' | tr '\n' ' ' | cut -c1-400 || true)
  echo "::error::MAESTRO_HEAD(rc=$RC) :: $(head -n 15 .maestro-debug/maestro.log | tr '\n' ' ' | cut -c1-900)"
  echo "::error::MAESTRO_TAIL(rc=$RC) :: $(grep -E 'COMPLETED|FAILED|WARNED|Assertion' .maestro-debug/maestro.log | tail -n 12 | tr '\n' ' ' | cut -c1-900)"
  echo "::error::UI_DUMP :: ${FOCUS_WIN} :: ${UI_SUMMARY:0:700}"
  echo "::error::APP_LOG :: ${APP_LOG}"
  exit "$RC"
fi
