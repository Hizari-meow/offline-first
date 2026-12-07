const fs = require("node:fs");
const path = require("node:path");
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const NETWORK_SECURITY_XML = `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
    <domain includeSubdomains="true">localhost</domain>
    <domain includeSubdomains="false">127.0.0.1</domain>
    <domain includeSubdomains="false">10.0.2.2</domain>
  </domain-config>
</network-security-config>
`;

function applyCleartextPolicyToManifest(manifest, allowCleartext) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  if (allowCleartext) {
    delete app.$["android:usesCleartextTraffic"];
    app.$["android:networkSecurityConfig"] = "@xml/network_security_config";
  } else {
    app.$["android:usesCleartextTraffic"] = "false";
    delete app.$["android:networkSecurityConfig"];
  }
  return manifest;
}

/**
 * Mặc định (build thường / release): tắt hoàn toàn HTTP cleartext (`android:usesCleartextTraffic="false"`).
 * Chỉ mở HTTP loopback (`localhost`, `127.0.0.1`, `10.0.2.2`) khi bật cờ `EXPO_E2E_CLEARTEXT=1` lúc prebuild cho Maestro CI.
 */
function withLocalhostCleartext(config) {
  const allowCleartext = process.env.EXPO_E2E_CLEARTEXT === "1";

  config = withAndroidManifest(config, (cfg) => {
    cfg.modResults = applyCleartextPolicyToManifest(cfg.modResults, allowCleartext);
    return cfg;
  });

  config = withDangerousMod(config, [
    "android",
    (cfg) => {
      const xmlPath = path.join(
        cfg.modRequest.platformProjectRoot,
        "app/src/main/res/xml/network_security_config.xml",
      );
      if (allowCleartext) {
        fs.mkdirSync(path.dirname(xmlPath), { recursive: true });
        fs.writeFileSync(xmlPath, NETWORK_SECURITY_XML);
      } else if (fs.existsSync(xmlPath)) {
        fs.unlinkSync(xmlPath);
      }
      return cfg;
    },
  ]);

  return config;
}

module.exports = withLocalhostCleartext;
module.exports.applyCleartextPolicyToManifest = applyCleartextPolicyToManifest;
