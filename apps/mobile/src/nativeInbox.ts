import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import { configureIncomingShares } from "@ui/lib/immersionInbox";

interface NativeShare {
  id: string;
  uri: string;
  source?: string;
  capturedAt?: number;
}

const inbox = registerPlugin<{
  selectOwner(input: { owner: string }): Promise<void>;
  list(input: { owner: string }): Promise<{ items: NativeShare[] }>;
  remove(input: { owner: string; id: string }): Promise<void>;
  addListener(event: "pending", fn: () => void): Promise<PluginListenerHandle>;
}>("SaviInbox");

let detach: (() => void) | undefined;

function displayName(source: unknown, suffix: string, index: number) {
  const name = typeof source === "string" ? source.trim() : "";
  if (name.length <= 240 && !/[\\/:?#\p{Cc}\p{Cf}]/u.test(name)) {
    const ext = "." + suffix;
    const stem = name.toLowerCase().endsWith(ext)
      ? name.slice(0, -ext.length)
      : name;
    if (stem && !/^\.+$/.test(stem)) return stem + ext;
  }
  return "Shared file " + (index + 1) + "." + suffix;
}

export async function clearShareOwner() {
  if (!["android", "ios"].includes(Capacitor.getPlatform())) return;
  detach?.();
  await inbox.selectOwner({ owner: "" }).catch(() => {
    // Access is already detached. The next session must select its own owner.
  });
}

async function localShareUrl(
  owner: string,
  id: string,
  uri: string,
  ios: boolean,
) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(owner),
  );
  const directory = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  const missing = "Share missing. Please share again.";
  if (
    !/^[a-f0-9]{64}\.(txt|srt|vtt|pdf|m4a|mp3|wav|ogg|flac|png|jpg)$/.test(
      id,
    ) ||
    !uri.startsWith("file:///") ||
    !uri.endsWith(
      "/files/inbox/" + directory + "/" + (ios ? id + "/" : "") + id,
    )
  )
    throw Error(missing);
  const path = new URL(uri).pathname;
  const url = Capacitor.convertFileSrc(uri);
  const origin = ios ? "capacitor://localhost" : location.origin;
  if (
    (ios && location.protocol + "//" + location.host !== origin) ||
    uri !== "file://" + path ||
    url !== origin + "/_capacitor_file_" + path
  )
    throw Error(missing);
  return url;
}

export function listenForShares(owner: string) {
  const platform = Capacitor.getPlatform();
  if (platform !== "android" && platform !== "ios") return () => {};
  const ios = platform === "ios";
  detach?.();
  if (!owner) {
    void clearShareOwner();
    return () => {};
  }
  let current = true;
  const check = () => {
    if (!current) throw Error("Account changed. Reopen your inbox.");
  };
  const listener = inbox
    .addListener("pending", () => {
      if (current) window.dispatchEvent(new Event("soak-inbox"));
    })
    .catch(() => undefined);
  const ready = inbox.selectOwner({ owner }).then(
    () => true,
    () => false,
  );
  configureIncomingShares(async () => {
    if (!(await ready)) throw Error("Reopen your inbox.");
    check();
    const { items } = await inbox.list({ owner });
    check();
    return items.map(({ id, uri, source, capturedAt }, index) => {
      const suffix = id.split(".").pop()!;
      const label = displayName(source, suffix, index);
      return {
        id,
        label,
        capturedAt:
          capturedAt &&
          Number.isSafeInteger(capturedAt) &&
          capturedAt > 0 &&
          capturedAt <= Date.now()
            ? capturedAt
            : undefined,
        async read() {
          check();
          const url = await localShareUrl(owner, id, uri, ios);
          check();
          // WKWebView serves local media without HTTP status unless ranged.
          const response = await fetch(url, {
            redirect: "error",
            ...(ios ? { headers: { Range: "bytes=0-" } } : {}),
          });
          check();
          if (!response.ok) throw Error("Share missing. Please share again.");
          const body = await response.blob();
          check();
          return new File([body], label, { type: body.type });
        },
        async discard() {
          check();
          await inbox.remove({ owner, id });
          check();
        },
      };
    });
  });
  detach = () => {
    current = false;
    detach = undefined;
    configureIncomingShares();
    void listener
      .then((value) => value?.remove())
      .catch(() => {
        // The stale callback is inert because current is already false.
      });
  };
  return () => {
    if (current) void clearShareOwner();
  };
}
