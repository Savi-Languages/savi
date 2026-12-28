import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import { configureIncomingShares } from "@ui/lib/immersionInbox";

const inbox = registerPlugin<{
  selectOwner(input: { owner: string }): Promise<void>;
  list(input: {
    owner: string;
  }): Promise<{ items: { id: string; uri: string }[] }>;
  remove(input: { owner: string; id: string }): Promise<void>;
  addListener(event: "pending", fn: () => void): Promise<PluginListenerHandle>;
}>("SaviInbox");

export function listenForShares(owner: string) {
  if (Capacitor.getPlatform() !== "android") return () => {};
  let current = true;
  const check = () => {
    if (!current) throw Error("Account changed. Reopen your inbox.");
  };
  const ready = inbox.selectOwner({ owner }).then(
    () => true,
    () => false,
  );
  const listener = inbox
    .addListener("pending", () => {
      if (current) window.dispatchEvent(new Event("soak-inbox"));
    })
    .catch(() => undefined);
  configureIncomingShares(async () => {
    if (!(await ready)) throw Error("Reopen your inbox.");
    check();
    const { items } = await inbox.list({ owner });
    check();
    return items.map(({ id, uri }, index) => {
      const suffix = id.split(".").pop()!;
      const label = "Shared file " + (index + 1) + "." + suffix;
      return {
        id,
        label,
        async read() {
          check();
          const response = await fetch(Capacitor.convertFileSrc(uri));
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
  return () => {
    current = false;
    configureIncomingShares();
    void listener.then((value) => value?.remove()).catch(() => {});
    void inbox.selectOwner({ owner: "" }).catch(() => {});
  };
}
