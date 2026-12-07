// eslint-disable-next-line @typescript-eslint/no-require-imports
const { applyCleartextPolicyToManifest } = require("../plugins/withLocalhostCleartext");

function sampleManifest() {
  return {
    manifest: {
      application: [
        {
          $: {
            "android:name": ".MainApplication",
          },
        },
      ],
    },
  };
}

describe("withLocalhostCleartext Android release manifest policy", () => {
  it("disables cleartext traffic explicitly on standard/release builds (allowCleartext=false)", () => {
    const manifest = applyCleartextPolicyToManifest(sampleManifest(), false);
    const attrs = manifest.manifest.application[0]!.$;
    expect(attrs["android:usesCleartextTraffic"]).toBe("false");
    expect(attrs["android:networkSecurityConfig"]).toBeUndefined();
  });

  it("attaches @xml/network_security_config only when EXPO_E2E_CLEARTEXT=1", () => {
    const manifest = applyCleartextPolicyToManifest(sampleManifest(), true);
    const attrs = manifest.manifest.application[0]!.$;
    expect(attrs["android:usesCleartextTraffic"]).toBeUndefined();
    expect(attrs["android:networkSecurityConfig"]).toBe("@xml/network_security_config");
  });
});
