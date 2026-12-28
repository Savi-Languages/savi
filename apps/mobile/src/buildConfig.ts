const defaultApiOrigin = "https://savi.tianxiaocao.com";
const trustedApiOrigins = new Set([
  defaultApiOrigin,
  "https://savi-languages-prod.web.app",
]);

export function mobileApiOrigin(value: string | undefined): string {
  const origin = (value?.trim() || defaultApiOrigin).replace(/\/$/, "");
  if (!trustedApiOrigins.has(origin))
    throw new Error("VITE_SAVI_API_URL must be an approved Savi HTTPS origin.");
  return origin;
}

/**
 * Fail before packaging an ordinary app that cannot initialize account access.
 */
export function validateMobileBuildConfig(
  env: Record<string, string | undefined>,
): string {
  if (env.VITE_SAVI_MOBILE_QA === "1")
    return mobileApiOrigin(env.VITE_SAVI_API_URL);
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
  return mobileApiOrigin(env.VITE_SAVI_API_URL);
}
