import { expect, it, vi } from "vitest";
import { incomingShares } from "@ui/lib/immersionInbox";
import { listenForShares } from "./nativeInbox";

const mock = vi.hoisted(() => ({
  selectOwner: vi.fn(async () => {}),
  addListener: vi.fn(async () => ({ remove: vi.fn() })),
  list: vi.fn(async () => ({
    items: [{ id: "first.txt", uri: "file:///first.txt" }],
  })),
  remove: vi.fn(async () => {}),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: () => "android",
    convertFileSrc: () => "https://localhost/synthetic",
  },
  registerPlugin: () => mock,
}));

it("only reads an explicit share and fences actions at sign-out", async () => {
  const fetcher = vi.fn(async () => new Response("shared passage"));
  vi.stubGlobal("fetch", fetcher);
  try {
    const close = listenForShares("alice");
    const [entry] = await incomingShares();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await (await entry.read()).text()).toBe("shared passage");
    expect(mock.remove).not.toHaveBeenCalled();
    close();
    expect(await incomingShares()).toEqual([]);
    await expect(entry.read()).rejects.toThrow(/Account/);
    await expect(entry.discard()).rejects.toThrow(/Account/);
    expect(mock.selectOwner).toHaveBeenLastCalledWith({ owner: "" });
    expect(mock.remove).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("leaves a missing share removable without any import", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  const close = listenForShares("bob");
  try {
    const [entry] = await incomingShares();
    await expect(entry.read()).rejects.toThrow(/missing/);
    await entry.discard();
    expect(mock.remove).toHaveBeenCalledWith({ owner: "bob", id: "first.txt" });
  } finally {
    close();
    vi.unstubAllGlobals();
  }
});
