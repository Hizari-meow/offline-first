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
  "$ADB" logcat -d -t 250 >.maestro-debug/logcat.txt || true
  "$ADB" exec-out screencap -p >.maestro-debug/screen.png || true
  cp -R "$HOME/.maestro/tests" .maestro-debug/tests 2>/dev/null || true
  echo "::error::MAESTRO_HEAD(rc=$RC) :: $(head -n 15 .maestro-debug/maestro.log | tr '\n' ' ' | cut -c1-900)"
  echo "::error::MAESTRO_FAIL(rc=$RC) :: $(tail -n 15 .maestro-debug/maestro.log | tr '\n' ' ' | cut -c1-900)"
  echo "::error::LOGCAT_ERR :: $(grep -iE 'AndroidRuntime|ReactNativeJS|FATAL|Exception|Sqlite' .maestro-debug/logcat.txt | tail -n 8 | tr '\n' ' ' | cut -c1-900)"
  exit "$RC"
fi
