/**
 * Accept only the app-owned PKCE callback. Never import bearer tokens from
 * URLs.
 */
export function authCode(url: string): string | null {
  try {
    const u = new URL(url);
    if (
      u.protocol !== "savi:" ||
      u.host !== "auth" ||
      u.username ||
      u.password ||
      u.pathname !== "/callback" ||
      u.hash
    )
      return null;
    const [code, duplicate] = u.searchParams.getAll("code");
    if (duplicate !== undefined || !code) return null;
    return /^[A-Za-z0-9_-]{8,512}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

export function createAuthCallback(exchange: (code: string) => void) {
  const exchanged = new Set<string>();
  return (url: string) => {
    const code = authCode(url);
    if (!code || exchanged.has(code)) return;
    // Capacitor can deliver the same one-time code through both URL sources.
    exchanged.add(code);
    exchange(code);
  };
}

/** The media notification uses this internal link to return to its episode.
 * Keep its parser as strict as the auth callback parser: it is an intent from
 * Android, not a trusted in-app button. */
export function playerEpisodeId(url: string): string | null {
  try {
    const u = new URL(url);
    if (
      u.protocol !== "savi:" ||
      u.hostname !== "player" ||
      (u.pathname !== "" && u.pathname !== "/")
    )
      return null;
    const episode = u.searchParams.get("episode");
    return episode &&
      episode.length <= 512 &&
      !/[\u0000-\u001f\u007f]/.test(episode)
      ? episode
      : null;
  } catch {
    return null;
  }
}
