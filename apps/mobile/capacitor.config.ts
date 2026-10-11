import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId:
    process.env.VITE_SAVI_MOBILE_QA === "1"
      ? "com.savilanguages.mobile.qa"
      : "com.savilanguages.mobile",
  appName: process.env.VITE_SAVI_MOBILE_QA === "1" ? "Savi QA" : "Savi",
  loggingBehavior: "none",
  backgroundColor: "#101318",
  webDir: "dist",
  // Ship bundled assets. Never a remote server URL or a desktop localhost API.
  ios: { contentInset: "never", preferredContentMode: "mobile" },
  android: { allowMixedContent: false },
  plugins: { CapacitorHttp: { enabled: true }, Keyboard: { resize: "body" } },
};
export default config;
