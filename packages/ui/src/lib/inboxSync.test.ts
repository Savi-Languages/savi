import { expect, it, vi } from "vitest";
import { DriveClient, type DriveFile } from "./drive";
import { ImmersionInbox } from "./immersionInbox";
import { InboxSync } from "./inboxSync";
import type { ReadingCache } from "./reading/cache";

function cache() {
  const data = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return data.get(key) as T | undefined;
    },
    async put(key, value) {
      data.set(key, value);
    },
    async putMany(entries) {
      for (const [key, value] of entries) data.set(key, value);
    },
    async delete(key) {
      data.delete(key);
    },
    async deleteMany(keys) {
      for (const key of keys) data.delete(key);
    },
    async all<T>(prefix: string) {
      return [...data].flatMap(([key, value]) =>
        key.startsWith(prefix) ? [value as T] : [],
      );
    },
  } satisfies ReadingCache;
}

function fixture() {
  let active = "alice";
  const account = {
    connected: true,
    googleEmail: "qa@example.test",
    updatedAtMs: 12,
  };
  const status = vi.fn(async () => ({ ...account }));
  const remote: DriveFile[] = [];
  const bodies = new Map<string, ArrayBuffer>();
  let metadata: DriveFile;
  let puts = 0;
  const interrupted = { loseReply: false, relink: false, started: () => {} };
  const requests = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === "POST" && url.searchParams.has("uploadType")) {
        if (interrupted.relink) {
          interrupted.relink = false;
          account.googleEmail = "another@example.test";
          return new Response(null, { status: 401 });
        }
        metadata = JSON.parse(String(init.body));
        interrupted.started();
        return new Response(null, {
          headers: { location: "https://upload.test/one" },
        });
      }
      if (init?.method === "PUT" && url.host === "upload.test") {
        const id = "remote-" + ++puts;
        const bytes = init.body as ArrayBuffer;
        bodies.set(id, bytes);
        remote.push({ ...metadata, id, size: bytes.byteLength });
        if (interrupted.loseReply) throw Error("lost reply");
        return Response.json({ id, size: String(bytes.byteLength) });
      }
      if (url.searchParams.get("alt") === "media") {
        const id = url.pathname.split("/").pop()!;
        return new Response(bodies.get(id));
      }
      const query = url.searchParams.get("q") ?? "";
      if (query.includes("soakInbox")) return Response.json({ files: remote });
      if (query.includes("saviV")) return Response.json({ files: [] });
      throw Error("Unexpected request " + url.pathname);
    },
  );
  const drive = new DriveClient({
    mintToken: async () => ({
      accessToken: "synthetic",
      expiresAtMs: Date.now() + 3600000,
    }),
    fetchFn: requests,
  });
  function device(host: string, disk = cache()) {
    const scope = () => host + "|dev:" + active;
    const store = new ImmersionInbox(disk, scope(), scope);
    const sync = new InboxSync(store, drive, status);
    return { store, sync, restart: () => device(host, disk) };
  }
  return {
    device,
    drive,
    account,
    status,
    requests,
    remote,
    bodies,
    interrupted,
    switchUser: () => {
      active = "bob";
    },
  };
}

const text = () => new File(["夕暮れ"], "元の文.txt", { type: "text/plain" });

it("keeps article text and sources out of enabled Drive sync", async () => {
  const f = fixture();
  const { store, sync, restart } = f.device("web");
  await sync.enable(await sync.destination());
  const source = "https://en.wikipedia.org/wiki/Paper_Moon";
  const item = await store.addArticle("Synthetic passage", source);
  await expect(sync.queue(item.id)).rejects.toThrow(/local/);
  await restart().sync.refresh();
  expect(f.remote).toEqual([]);
  expect(f.bodies.size).toBe(0);
  expect(JSON.stringify(f.requests.mock.calls)).not.toContain("Paper_Moon");
  expect(await store.list()).toEqual([item]);
});

it("never sends local entries without per-file consent", async () => {
  const f = fixture();
  const { store, sync } = f.device("phone");
  const item = await store.add(text());
  expect(await sync.refresh()).toEqual([]);
  expect(f.status).not.toHaveBeenCalled();
  expect(f.requests).not.toHaveBeenCalled();
  await expect(sync.queue(item.id)).rejects.toThrow();
  await sync.enable(await sync.destination());
  await sync.refresh();
  expect(f.remote).toEqual([]);
  await sync.queue(item.id);
  await store.remove(item.id);
  await sync.refresh();
  expect(f.remote).toEqual([]);
});

it("restores one original on another device after a lost reply", async () => {
  const f = fixture();
  const a = f.device("phone");
  const b = f.device("desktop");
  const item = await a.store.add(text(), 1700000000123);
  await a.sync.enable(await a.sync.destination());
  await a.sync.queue(item.id);
  expect(f.remote).toHaveLength(0);
  f.interrupted.loseReply = true;
  const reopened = a.restart();
  await expect(reopened.sync.refresh()).rejects.toThrow();
  expect(f.remote).toHaveLength(1);
  expect((await a.store.list())[0].transfer?.state).toBe("queued");
  f.interrupted.loseReply = false;
  await Promise.all([a.sync.refresh(), reopened.sync.refresh()]);
  expect(f.remote).toHaveLength(1);
  expect(f.remote[0].appProperties).not.toHaveProperty("saviV");
  expect(JSON.stringify(f.remote)).not.toContain("dev:alice");
  expect(JSON.stringify(f.remote)).not.toContain("qa@example.test");
  expect((await a.store.list())[0].transfer?.state).toBe("synced");
  expect(await b.sync.refresh()).toEqual([]);
  await b.sync.enable(await b.sync.destination());
  const [copy] = await b.sync.refresh();
  expect(copy.title).toBe(item.title);
  const local = await b.sync.receive(copy);
  expect(local.at).toBe(item.at);
  expect(local.kind).toBe(item.kind);
  expect(await (await b.store.file(local.id)).text()).toBe("夕暮れ");
  expect(await b.sync.refresh()).toEqual([]);
  expect(await b.store.list()).toHaveLength(1);
  expect(await f.drive.listSaviFiles()).toEqual([]);
});

it.each([
  ["Article.txt", "https://example.test/story", "Link", "text/plain"],
  ["Selected.txt", "夕暮れ", "Text", "text/plain"],
  ["Notes.md", "# Test", "Text", "text/markdown"],
  ["Train.vtt", "WEBVTT", "Subtitles", "text/vtt"],
  [
    "Train.srt",
    "1\n00:00:01,000 --> 00:00:02,000\nTest",
    "Subtitles",
    "application/x-subrip",
  ],
  ["Page.pdf", "%PDF-1.4", "PDF", "application/pdf"],
  ["Photo.JPG", "\xff\xd8\xff", "Screenshot", "image/jpeg"],
  ["Screen.png", "\x89PNG\r\n\x1a\n", "Screenshot", "image/png"],
  ["Voice.M4A", "0000ftypM4A ", "Audio", "audio/mp4"],
  ["Podcast.mp3", "ID3", "Audio", "audio/mpeg"],
  ["Memo.wav", "RIFF0000WAVE", "Audio", "audio/wav"],
  ["Recording.ogg", "OggS", "Audio", "audio/ogg"],
  ["Sound.flac", "fLaC", "Audio", "audio/flac"],
])(
  "restores the file type for %s on a second device",
  async (name, sample, kind, type) => {
    const f = fixture();
    const a = f.device("phone");
    const b = f.device("tablet");
    const payload =
      kind === "Screenshot"
        ? Uint8Array.from(sample, (s) => s.charCodeAt(0))
        : new TextEncoder().encode(sample);
    const item = await a.store.add(new File([payload], name, { type }), 100);
    await a.sync.enable(await a.sync.destination());
    await a.sync.queue(item.id);
    await a.sync.refresh();
    await b.sync.enable(await b.sync.destination());
    const [copy] = await b.sync.refresh();
    const saved = await b.sync.receive(copy);
    expect(saved).toMatchObject({ title: name, kind, at: 100 });
    const file = await b.store.file(saved.id);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(payload);
    expect(file.type).toBe(type);
  },
);

it("rejects wrong owners, changed bytes and unexpected size", async () => {
  const f = fixture();
  const a = f.device("a");
  const b = f.device("b");
  await a.sync.enable(await a.sync.destination());
  await a.sync.queue((await a.store.add(text())).id);
  await a.sync.refresh();
  await b.sync.enable(await b.sync.destination());
  const [copy] = await b.sync.refresh();
  f.bodies.set(f.remote[0].id, await new Blob(["改変文"]).arrayBuffer());
  await expect(b.sync.receive(copy)).rejects.toThrow();
  expect(await b.store.list()).toEqual([]);
  f.remote[0].size = 100 * 1048576;
  expect(await b.sync.refresh()).toEqual([]);
  f.remote[0].size = text().size;
  f.switchUser();
  await expect(b.sync.receive(copy)).rejects.toThrow(/Account/);
  const other = b.restart();
  await other.sync.enable(await other.sync.destination());
  expect(await other.sync.refresh()).toEqual([]);
  expect(await other.store.list()).toEqual([]);
});

it("does not carry consent to another Drive connection", async () => {
  const f = fixture();
  const { sync, store } = f.device("phone");
  await sync.enable(await sync.destination());
  await sync.queue((await store.add(text())).id);
  f.account.googleEmail = "changed@example.test";
  await expect(sync.refresh()).rejects.toThrow();
  expect(f.remote).toEqual([]);
  await sync.disable();
  await sync.enable(await sync.destination());
  await sync.refresh();
  expect(f.remote).toEqual([]);
  f.account.connected = false;
  await expect(sync.destination()).rejects.toThrow();
});

it("stops the byte transfer on account change during setup", async () => {
  const f = fixture();
  const { sync, store } = f.device("phone");
  await sync.enable(await sync.destination());
  await sync.queue((await store.add(text())).id);
  f.interrupted.started = f.switchUser;
  await expect(sync.refresh()).rejects.toThrow(/Account/);
  expect(f.remote).toEqual([]);
});

it("stops the scoped uploader if Drive disconnects before PUT", async () => {
  const f = fixture();
  const { sync, store } = f.device("phone");
  await sync.enable(await sync.destination());
  await sync.queue((await store.add(text())).id);
  f.interrupted.started = () => f.drive.clearToken();
  await expect(sync.refresh()).rejects.toThrow();
  expect(f.remote).toEqual([]);
});

it("never changes Drive during an upload retry", async () => {
  const f = fixture();
  const { sync, store } = f.device("phone");
  await sync.enable(await sync.destination());
  await sync.queue((await store.add(text())).id);
  f.interrupted.relink = true;
  await expect(sync.refresh()).rejects.toThrow(/Drive changed/);
  expect(f.remote).toHaveLength(0);
  expect(
    f.requests.mock.calls.filter(([, init]) => init?.method === "POST"),
  ).toHaveLength(1);
  expect((await store.list())[0].transfer?.state).toBe("queued");
});

it("keeps a good recovery copy visible when local bytes are gone", async () => {
  const f = fixture();
  const disk = cache();
  const { sync, store } = f.device("phone", disk);
  await sync.enable(await sync.destination());
  const item = await store.add(text());
  await sync.queue(item.id);
  await sync.refresh();
  await disk.delete("account:phone|dev:alice:inbox:data:" + item.id);
  const [copy] = await sync.refresh();
  expect(copy.title).toBe(item.title);
  await sync.receive(copy);
  expect(await (await store.file(item.id)).text()).toBe("夕暮れ");
  f.remote[0].size = 1;
  await sync.refresh();
  expect((await store.list())[0].transfer).toBeUndefined();
});

it("a missing file cannot block later uploads", async () => {
  const f = fixture();
  const disk = cache();
  const { sync, store } = f.device("phone", disk);
  await sync.enable(await sync.destination());
  const good = await store.add(text(), 10);
  const bad = await store.add(new File(["broken"], "Broken.txt"), 20);
  await sync.queue(good.id);
  await sync.queue(bad.id);
  await disk.delete("account:phone|dev:alice:inbox:data:" + bad.id);
  await expect(sync.refresh()).rejects.toThrow(/Broken.txt/);
  expect(f.remote).toHaveLength(1);
  const [broken, saved] = await store.list();
  expect(broken.transfer?.state).toBe("queued");
  expect(saved.transfer?.state).toBe("synced");
});
