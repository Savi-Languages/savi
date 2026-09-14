import { Preferences } from "@capacitor/preferences";
/** Device UI caches are partitioned when a different account signs in. The
 * event outbox has its own per-event ownership and is never reassigned. */
export async function selectAccountCache(owner: string): Promise<void> {
  const { value: previous } = await Preferences.get({
    key: "active-cache-owner",
  });
  if (previous === owner) return;
  const keys = Object.keys(localStorage).filter(
    (k) =>
      k.startsWith("savi.") &&
      !["savi.token", "savi.baseUrl"].includes(k) &&
      !k.startsWith("savi.daemon."),
  );
  if (previous) {
    const entries = Object.fromEntries(
      keys.map((k) => [k, localStorage.getItem(k)]),
    );
    await Preferences.set({
      key: "ui-cache:" + previous,
      value: JSON.stringify(entries),
    });
  }
  for (const key of keys) localStorage.removeItem(key);
  const { value } = await Preferences.get({ key: "ui-cache:" + owner });
  if (value) {
    const entries = JSON.parse(value);
    for (const [key, val] of Object.entries(entries)) {
      if (
        key.startsWith("savi.") &&
        !["savi.token", "savi.baseUrl"].includes(key) &&
        !key.startsWith("savi.daemon.") &&
        typeof val === "string"
      )
        localStorage.setItem(key, val);
    }
  }
  await Preferences.set({ key: "active-cache-owner", value: owner });
}
