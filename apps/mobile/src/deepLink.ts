/** Accept only the app-owned PKCE callback. Never import bearer tokens from URLs. */
export function authCode(url: string): string | null {
  try {
    const u = new URL(url);
    if (
      u.protocol !== "savi:" ||
      u.hostname !== "auth" ||
      u.pathname !== "/callback" ||
      u.hash
    )
      return null;
    const code = u.searchParams.get("code");
    return code && /^[A-Za-z0-9_-]{8,512}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}
