export const mobileCloudUrl = "https://savi.tianxiaocao.com";

/**
 * Fail before packaging an ordinary app that cannot initialize account access.
 */
export function validateMobileBuildConfig(
  env: Record<string, string | undefined>,
): void {
  if (env.VITE_SAVI_MOBILE_QA === "1") return;
  const missing = [
    "VITE_SUPABASE_URL",
    "VITE_SUPABASE_ANON_KEY",
    "VITE_SAVI_API_URL",
  ].filter((key) => !env[key]?.trim());
  if (missing.length)
    throw new Error(
      `Missing mobile build configuration: ${missing.join(", ")}. Set these ` +
        `in apps/.env or the build environment before packaging.`,
    );
  const configured = env.VITE_SAVI_API_URL!.trim();
  const target = URL.canParse(configured) ? new URL(configured) : null;
  if (target?.href.replace(/\/+$/, "") !== mobileCloudUrl)
    throw new Error(
      `Set VITE_SAVI_API_URL to ${mobileCloudUrl}. The native app uses ` +
        "this cloud for signed-in requests.",
    );
}
