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

export function createAuthCallback<Result>(
  exchange: (code: string) => Promise<void>,
  signOut: () => Promise<Result>,
  onError: () => void,
) {
  const exchanged = new Set<string>();
  const pending = new Set<Promise<void>>();
  let signingOut: Promise<Result> | undefined;

  return {
    handle(url: string) {
      const code = authCode(url);
      if (!code || signingOut || exchanged.has(code)) return;
      // Capacitor can deliver the same one-time code through both URL sources.
      exchanged.add(code);
      const task = Promise.resolve()
        .then(() => exchange(code))
        .catch(() => {
          if (!signingOut) onError();
        })
        .finally(() => {
          pending.delete(task);
        });
      pending.add(task);
      return task;
    },
    signOut() {
      // The SDK can persist a session when an exchange resolves.
      signingOut ??= Promise.allSettled(pending)
        .then(signOut)
        .finally(() => {
          signingOut = undefined;
        });
      return signingOut;
    },
  };
}

interface AppUrlSource {
  addListener(
    event: "appUrlOpen",
    listener: (event: { url: string }) => void,
  ): Promise<{ remove(): Promise<void> }>;
  getLaunchUrl(): Promise<{ url: string } | undefined>;
}

export function listenForAppUrls(
  source: AppUrlSource,
  handle: (url: string) => void,
) {
  let active = true;
  const receive = ({ url }: { url: string }) => {
    if (active) handle(url);
  };
  const listener = source.addListener("appUrlOpen", receive).catch(() => null);
  // Some webviews reject the optional launch lookup. The live listener stays.
  void source
    .getLaunchUrl()
    .catch(() => undefined)
    .then((launch) => {
      if (launch?.url) receive(launch);
    });
  return () => {
    active = false;
    void listener.then((handle) => handle?.remove()).catch(() => {});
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
