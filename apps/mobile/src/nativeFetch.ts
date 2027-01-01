import { Preferences } from "@capacitor/preferences";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
const generations = new Map<string, number>();
const unusable = new Set<string>();
const settingsWrites = new Map<string, Promise<void>>();

async function writeSettings(group: string, patch: () => Promise<void>) {
  const previous = settingsWrites.get(group) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(patch);
  settingsWrites.set(group, next);
  try {
    await next;
  } finally {
    if (settingsWrites.get(group) === next) settingsWrites.delete(group);
  }
}
const digest = async (value: string) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
/** Cached reads only. Explicit AI calls and activity writes never become fake
 * successes. Successful mutations invalidate older snapshots of that resource.
 */
export function cachedNativeFetch(transport: typeof fetch): typeof fetch {
  return async (input, init) => {
    const req = new Request(input, init);
    if (
      req.method === "HEAD" ||
      (req.method === "GET" && req.cache === "no-store")
    )
      return transport(input, init);
    let owner: string | null = null;
    try {
      owner = accountSubject(
        req.headers.get("authorization")?.replace(/^Bearer /, ""),
      );
    } catch {
      /* unsigned */
    }
    const url = new URL(req.url),
      resource = url.pathname.split("/")[2];
    // A stored response must never settle the player's decision about
    // whether another device has moved on. The player has its own cache.
    if (resource === "playback-positions") return transport(input, init);
    const prefix = owner
      ? "response:" + (await digest(JSON.stringify([owner, url.origin]))) + ":"
      : null;
    const group = prefix + resource + ":",
      generation = generations.get(group) ?? 0;
    let cacheIdentity = req.url;
    let readOnly =
      req.method === "GET" ||
      (req.method === "POST" && url.pathname === "/v2/study/coverage");
    let saveGeneratedCard = false;
    if (
      req.method === "POST" &&
      ["/v2/review/card", "/v2/tokenize", "/v2/study/episode"].includes(
        url.pathname,
      )
    ) {
      const body = await req.clone().json();
      if (
        url.pathname === "/v2/tokenize" ||
        url.pathname === "/v2/study/episode"
      ) {
        readOnly = true;
        cacheIdentity += JSON.stringify(body);
      } else if (!body.promptOnly && !body.defaultPrompt) {
        readOnly = !body.enrich && body.instructions === undefined;
        saveGeneratedCard = !!body.enrich;
        cacheIdentity += JSON.stringify([
          body.episodeId,
          body.term,
          body.lineText,
          body.context ?? [],
        ]);
      }
    }
    const eligible =
      prefix &&
      url.pathname !== "/v2/study/coverage" &&
      (readOnly || saveGeneratedCard) &&
      !/\/(token|keys|screenshot)(\/|$)/.test(url.pathname) &&
      url.pathname.startsWith("/v2/");
    const key = eligible ? group + (await digest(cacheIdentity)) : null;
    let response: Response;
    try {
      response = await transport(input, init);
    } catch (error) {
      if (
        key &&
        readOnly &&
        !unusable.has(group) &&
        generation === (generations.get(group) ?? 0)
      ) {
        const { value } = await Preferences.get({ key });
        if (value !== null) {
          let offline = value;
          if (resource === "settings") {
            // Cached preferences allow offline use, but cannot authorize
            // sending private transcripts after a reconnect.
            const cached = JSON.parse(value);
            if (cached?.settings) delete cached.settings.transcriptSync;
            offline = JSON.stringify(cached);
          }
          return new Response(offline, {
            headers: {
              "content-type": "application/json",
              "x-savi-offline": "1",
            },
          });
        }
      }
      throw error;
    }
    if (
      prefix &&
      response.ok &&
      !readOnly &&
      !saveGeneratedCard &&
      url.pathname.startsWith("/v2/")
    ) {
      const affected = new Set([resource]);
      if (
        [
          "watch-review",
          "events",
          "review",
          "words",
          "heard",
          "heard-text",
        ].includes(resource)
      )
        for (const name of [
          "watch-review",
          "words",
          "review",
          "stats",
          "knowledge",
          "study",
        ])
          affected.add(name);
      for (const name of affected) {
        const g = prefix + name + ":";
        generations.set(g, (generations.get(g) ?? 0) + 1);
        unusable.add(g);
      }
      try {
        const apply = async () => {
          let settingsPatch: { key: string; value: string } | null = null;
          const path = url.pathname.split("/");
          if (
            resource === "settings" &&
            req.method === "PUT" &&
            (path.length === 4 ||
              (path.length === 5 && path[4] === "if-version"))
          ) {
            const key = group + (await digest(url.origin + "/v2/settings"));
            const { value } = await Preferences.get({ key });
            if (value) {
              const snapshot = JSON.parse(value),
                row = await response.clone().json();
              if (snapshot.settings && row && "value" in row) {
                snapshot.settings[decodeURIComponent(path[3])] = row;
                settingsPatch = { key, value: JSON.stringify(snapshot) };
              }
            }
          }
          const { keys } = await Preferences.keys();
          await Promise.all(
            keys
              .filter(
                (k) =>
                  k !== settingsPatch?.key &&
                  [...affected].some((name) =>
                    k.startsWith(prefix + name + ":"),
                  ),
              )
              .map((key) => Preferences.remove({ key })),
          );
          if (settingsPatch) await Preferences.set(settingsPatch);
        };
        if (resource === "settings") await writeSettings(group, apply);
        else await apply();
        if (!settingsWrites.has(group))
          for (const name of affected) unusable.delete(prefix + name + ":");
      } catch {
        /* A cache error must not report an accepted write as failed. */
      }
    }
    if (
      key &&
      generation === (generations.get(group) ?? 0) &&
      response.ok &&
      response.headers.get("content-type")?.includes("json")
    ) {
      const text = await response.clone().text();
      if (
        text.length < 2_000_000 &&
        generation === (generations.get(group) ?? 0)
      )
        await Preferences.set({ key, value: text }).catch(() => {});
    }
    return response;
  };
}
