import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { incomingShares } from "@ui/lib/immersionInbox";
import { clearShareOwner, listenForShares } from "./nativeInbox";

const id = "a".repeat(64) + ".txt";
function uri(active: string) {
  return (
    "file:///data/user/0/com.savilanguages.mobile/files/inbox/" +
    active +
    "/" +
    id
  );
}
async function directory(owner: string) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(owner),
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
const mock = vi.hoisted(() => ({
  platform: vi.fn(() => "android"),
  convert: vi.fn((url: string) =>
    url.replace("file://", "https://localhost/_capacitor_file_"),
  ),
  selectOwner: vi.fn(async () => {}),
  addListener: vi.fn(async () => ({ remove: vi.fn() })),
  list: vi.fn(async ({ owner }: { owner: string }) => {
    const items: {
      id: string;
      uri: string;
      source?: string;
      capturedAt?: number;
    }[] = [{ id, uri: uri(await directory(owner)) }];
    return { items };
  }),
  remove: vi.fn(async () => {}),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: mock.platform,
    convertFileSrc: mock.convert,
  },
  registerPlugin: () => mock,
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("location", new URL("https://localhost/"));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("only reads an explicit share and fences actions at sign-out", async () => {
  const fetcher = vi.fn(async () => new Response("shared passage"));
  vi.stubGlobal("fetch", fetcher);
  try {
    const close = listenForShares("alice");
    const [entry] = await incomingShares();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await (await entry.read()).text()).toBe("shared passage");
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("https://localhost/_capacitor_file_/"),
      { redirect: "error" },
    );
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

it("keeps the source and time with a trusted suffix", async () => {
  const close = listenForShares("alice");
  const capturedAt = 1700000000123;
  vi.stubGlobal("fetch", async () => new Response("selected words"));
  try {
    const row = { id, uri: uri(await directory("alice")), capturedAt };
    mock.list.mockResolvedValueOnce({
      items: [
        { ...row, source: "話の続き" },
        { ...row, source: "story.pdf" },
        { ...row, source: "Notes.TXT" },
      ],
    });
    const [passage, disguised, notes] = await incomingShares();
    expect(passage.label).toBe("話の続き.txt");
    expect(passage.capturedAt).toBe(capturedAt);
    expect((await passage.read()).name).toBe(passage.label);
    expect(disguised.label).toBe("story.pdf.txt");
    expect(notes.label).toBe("Notes.txt");
  } finally {
    close();
  }
});

it("retains legacy shares and drops invalid display metadata", async () => {
  const close = listenForShares("alice");
  try {
    const row = { id, uri: uri(await directory("alice")) };
    mock.list.mockResolvedValueOnce({
      items: [
        row,
        { ...row, source: "../bad.txt", capturedAt: -1 },
        { ...row, source: "a\u202eb.txt", capturedAt: Infinity },
        { ...row, source: "https://example.test/?private=1" },
      ],
    });
    (await incomingShares()).forEach((share, index) => {
      expect(share.label).toBe("Shared file " + (index + 1) + ".txt");
      expect(share.capturedAt).toBeUndefined();
    });
  } finally {
    close();
  }
});

it("leaves a missing share removable without any import", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
  const close = listenForShares("bob");
  try {
    const [entry] = await incomingShares();
    await expect(entry.read()).rejects.toThrow(/missing/);
    await entry.discard();
    expect(mock.remove).toHaveBeenCalledWith({ owner: "bob", id });
  } finally {
    close();
    vi.unstubAllGlobals();
  }
});

it("revokes the owner and open reviews on a signed-out launch", async () => {
  await clearShareOwner();
  expect(mock.selectOwner).toHaveBeenCalledWith({ owner: "" });
  const close = listenForShares("alice");
  const [old] = await incomingShares();
  await clearShareOwner();
  expect(await incomingShares()).toEqual([]);
  await expect(old.discard()).rejects.toThrow(/Account/);
  await expect(old.read()).rejects.toThrow(/Account/);
  expect(mock.remove).not.toHaveBeenCalled();
  close();
  expect(mock.selectOwner).toHaveBeenCalledTimes(3);
});

it("reads iOS app group files on demand and fences stale reads", async () => {
  mock.platform.mockReturnValue("ios");
  const fetcher = vi.fn(async () => new Response("0000ftyp", { status: 206 }));
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("location", new URL("capacitor://localhost/"));
  mock.convert.mockImplementation((url) =>
    url.replace("file://", "capacitor://localhost/_capacitor_file_"),
  );
  const close = listenForShares("alice");
  try {
    const clip = "c".repeat(64) + ".m4a";
    const path = (folder: string) =>
      "file:///private/var/mobile/AppGroup/fixture/files/inbox/" +
      folder +
      "/" +
      clip +
      "/" +
      clip;
    const row = {
      id: clip,
      uri: path(await directory("alice")),
      source: "Memo",
    };
    mock.list.mockResolvedValueOnce({ items: [row] });
    const [share] = await incomingShares();
    expect(fetcher).not.toHaveBeenCalled();
    expect(share.label).toBe("Memo.m4a");
    expect(await (await share.read()).text()).toBe("0000ftyp");
    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining("capacitor://localhost/_capacitor_file_"),
      { redirect: "error", headers: { Range: "bytes=0-" } },
    );
    for (const uri of [
      path(await directory("bob")),
      row.uri.replace(clip, "other"),
      row.uri + "?extra",
      row.uri.replace("file://", "https://example.test"),
    ]) {
      mock.list.mockResolvedValueOnce({ items: [{ ...row, uri }] });
      const [entry] = await incomingShares();
      await expect(entry.read()).rejects.toThrow(/missing/);
    }
    expect(fetcher).toHaveBeenCalledOnce();
    await clearShareOwner();
    await expect(share.discard()).rejects.toThrow(/Account/);
    expect(mock.selectOwner).toHaveBeenLastCalledWith({ owner: "" });
  } finally {
    close();
    mock.convert.mockReset();
    mock.platform.mockReturnValue("android");
  }
});

it("does not select an inbox for an unsupported platform", async () => {
  mock.platform.mockReturnValue("web");
  try {
    const close = listenForShares("alice");
    expect(await incomingShares()).toEqual([]);
    close();
    await clearShareOwner();
    expect(mock.selectOwner).not.toHaveBeenCalled();
  } finally {
    mock.platform.mockReturnValue("android");
  }
});

it("keeps the new inbox active after old account cleanup", async () => {
  const previous = listenForShares("alice");
  const [old] = await incomingShares();
  const close = listenForShares("bob");
  try {
    previous();
    expect(mock.selectOwner).toHaveBeenLastCalledWith({ owner: "bob" });
    expect(await incomingShares()).toHaveLength(1);
    await expect(old.discard()).rejects.toThrow(/Account/);
    expect(mock.remove).not.toHaveBeenCalled();
  } finally {
    close();
  }
});

it("revokes in-flight reads when switching accounts", async () => {
  let resolve!: (res: Response) => void;
  const fetcher = vi.fn(
    () =>
      new Promise<Response>((done) => {
        resolve = done;
      }),
  );
  vi.stubGlobal("fetch", fetcher);
  const previous = listenForShares("alice");
  const [entry] = await incomingShares();
  const reading = entry.read();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const close = listenForShares("bob");
  try {
    resolve(new Response("previous"));
    await expect(reading).rejects.toThrow(/Account/);
    await expect(entry.discard()).rejects.toThrow(/Account/);
  } finally {
    previous();
    close();
  }
});

it("fetches only local files from the active inbox", async () => {
  const fetcher = vi.fn(async () => new Response("unexpected"));
  vi.stubGlobal("fetch", fetcher);
  const close = listenForShares("alice");
  try {
    const folder = await directory("alice");
    const sources = [
      "https://example.test/a.txt",
      "file:///data/local/" + id,
      uri(await directory("bob")),
      uri(folder).replace(id, "b".repeat(64) + ".txt"),
      uri(folder) + "?extra",
    ];
    for (const source of sources) {
      mock.list.mockResolvedValueOnce({ items: [{ id, uri: source }] });
      const [entry] = await incomingShares();
      await expect(entry.read()).rejects.toThrow(/missing/);
    }
    mock.convert.mockReturnValueOnce("https://example.test/redirect");
    const [entry] = await incomingShares();
    await expect(entry.read()).rejects.toThrow(/missing/);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    close();
  }
});
