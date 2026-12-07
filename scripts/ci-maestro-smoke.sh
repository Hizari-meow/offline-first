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

# Kiểm tra API live và mở reverse tunnel localhost:3000 từ Emulator -> Host CI
if ! curl -fsS http://127.0.0.1:3000/health >.maestro-debug/api-health.json 2>&1; then
  echo "::error::API_HEALTH_FAIL :: $(cat .maestro-debug/api-health.json .maestro-debug/api.log 2>/dev/null | tail -n 20 | tr '\n' ' ' | cut -c1-900)"
  exit 1
fi
"$ADB" reverse tcp:3000 tcp:3000 || {
  echo "::error::ADB_REVERSE_FAIL"
  exit 1
}

if ! "$ADB" install -r -t apps/mobile/android/app/build/outputs/apk/release/app-release.apk >.maestro-debug/adb-install.log 2>&1; then
  cat .maestro-debug/adb-install.log
  echo "::error::ADB_INSTALL_FAIL :: $(tr '\n' ' ' <.maestro-debug/adb-install.log | cut -c1-900)"
  exit 1
fi

export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_CLI_ANALYSIS_NOTIFICATION_DISABLED=true
export PATH="$HOME/.maestro/bin:$PATH"

"$HOME/.maestro/bin/maestro" --version >.maestro-debug/maestro-version.txt 2>&1 || true

dump_failure_context() {
  local rc="$1"
  local label="$2"
  "$ADB" logcat -d -t 500 >.maestro-debug/logcat.txt || true
  "$ADB" exec-out screencap -p >.maestro-debug/screen.png || true
  "$ADB" shell uiautomator dump /data/local/tmp/ui.xml >/dev/null 2>&1 || true
  "$ADB" shell cat /data/local/tmp/ui.xml >.maestro-debug/ui.xml 2>/dev/null || true
  cp -R "$HOME/.maestro/tests" .maestro-debug/tests 2>/dev/null || true
  UI_SUMMARY=$(python3 -c '
import os, xml.etree.ElementTree as ET
if os.path.exists(".maestro-debug/ui.xml") and os.path.getsize(".maestro-debug/ui.xml") > 0:
    root = ET.parse(".maestro-debug/ui.xml").getroot()
    vals = []
    for n in root.iter("node"):
        if n.attrib.get("visible-to-user", "true") != "true":
            continue
        for k in ("resource-id", "text", "content-desc"):
            v = n.attrib.get(k, "").strip()
            if v:
                vals.append(v)
    if not vals:
        vals = [n.attrib.get(k, "").strip() for n in root.iter("node") for k in ("resource-id", "text", "content-desc") if n.attrib.get(k, "").strip()]
    head, tail = vals[:20], vals[-20:] if len(vals) > 20 else []
    print(" | ".join(head) + (" ||TAIL|| " + " | ".join(tail) if tail else ""))
' 2>/dev/null || true)
  APP_LOG=$(grep -iE 'ReactNative|Expo|SQLite|SecureStore|expensetracker|AndroidRuntime|FATAL|chromium|libc' .maestro-debug/logcat.txt | tail -n 12 | tr '\n' ' ' | cut -c1-900 || true)
  FOCUS_WIN=$("$ADB" shell dumpsys window | grep -E 'mCurrentFocus|mFocusedApp' | tr '\n' ' ' | cut -c1-400 || true)
  FAIL_LINES=$(grep -B 1 -A 4 -E 'FAILED|Exception|Assertion' .maestro-debug/maestro.log | tail -n 12 | tr '\n' ' ' | tail -c 900 || true)
  LOG_TAIL=$(grep -E 'COMPLETED|FAILED' .maestro-debug/maestro.log | tail -n 15 | tr '\n' ' ' | tail -c 900 || true)
  echo "::error::MAESTRO_${label}_FAIL(rc=$rc) :: ${FAIL_LINES}"
  echo "::error::MAESTRO_${label}_TAIL(rc=$rc) :: ${LOG_TAIL}"
  echo "::error::UI_DUMP :: ${FOCUS_WIN} :: ${UI_SUMMARY:0:900}"
  echo "::error::APP_LOG :: ${APP_LOG}"
}

set +e
"$HOME/.maestro/bin/maestro" test --debug-output .maestro-debug --flatten-debug-output apps/mobile/.maestro/01-offline-and-register-sync.yaml >.maestro-debug/maestro.log 2>&1
RC=$?
set -e
cat .maestro-debug/maestro.log
if [ "$RC" -ne 0 ]; then
  dump_failure_context "$RC" "PART1"
  exit "$RC"
fi

echo "--- Simulating Device B live pull/push ---"
node scripts/e2e-push-device-b.mjs >.maestro-debug/device-b.log 2>&1 || {
  cat .maestro-debug/device-b.log
  dump_failure_context 1 "DEVICE_B"
  exit 1
}
cat .maestro-debug/device-b.log

set +e
"$HOME/.maestro/bin/maestro" test --debug-output .maestro-debug --flatten-debug-output apps/mobile/.maestro/02-live-pull-concurrent-write-logout.yaml >.maestro-debug/maestro-part2.log 2>&1
RC2=$?
set -e
cp .maestro-debug/maestro-part2.log .maestro-debug/maestro.log
cat .maestro-debug/maestro.log
if [ "$RC2" -ne 0 ]; then
  dump_failure_context "$RC2" "PART2"
  exit "$RC2"
fi

node scripts/e2e-push-device-b.mjs --verify-note "An trua song song" >>.maestro-debug/device-b.log 2>&1 || {
  cat .maestro-debug/device-b.log
  dump_failure_context 1 "VERIFY_TX2"
  exit 1
}
cat .maestro-debug/device-b.log

set +e
"$HOME/.maestro/bin/maestro" test --debug-output .maestro-debug --flatten-debug-output apps/mobile/.maestro/03-stage6-csv-applock-delete-account.yaml >.maestro-debug/maestro-part3.log 2>&1
RC3=$?
set -e
cp .maestro-debug/maestro-part3.log .maestro-debug/maestro.log
cat .maestro-debug/maestro.log
if [ "$RC3" -ne 0 ]; then
  dump_failure_context "$RC3" "PART3"
  exit "$RC3"
fi

node scripts/e2e-push-device-b.mjs --verify-deleted >>.maestro-debug/device-b.log 2>&1 || {
  cat .maestro-debug/device-b.log
  dump_failure_context 1 "VERIFY_DELETED"
  exit 1
}
cat .maestro-debug/device-b.log
