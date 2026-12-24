import { expect, it, vi } from "vitest";
import { ApiClient } from "./api";
import { OfflineQueue, MemoryQueueStore } from "./offlineQueue";

const jwt = (sub: string, exp: number, version = 1) =>
  "test." + btoa(JSON.stringify({ sub, exp, version })) + ".fixture";

function fixture() {
  const future = Math.floor(Date.now() / 1000) + 3600;
  const token = jwt("alice", future);
  const store = new MemoryQueueStore();
  const queue = new OfflineQueue(
    store,
    () => "alice",
    () => JSON.stringify(["https://cloud.invalid", "alice"]),
  );
  const requests: Headers[] = [];
  const client = () => {
    const values = new Map<string, string>();
    return new ApiClient({
      storage: {
        getItem: (k) => values.get(k) ?? null,
        setItem: (k, v) => values.set(k, v),
        removeItem: (k) => values.delete(k),
      },
      fetchFn: async (_url, options) => {
        requests.push(new Headers(options?.headers));
        return Response.json({ lemmas: 1, flagged: [] });
      },
    });
  };
  const cloud = client();
  cloud.setBaseUrl("https://cloud.invalid");
  cloud.setToken(token);
  const daemon = client();
  daemon.setBaseUrl("http://localhost:7777");
  daemon.setToken("local-capability");
  return { cloud, daemon, store, queue, requests, token, future };
}

const flag = { episodeId: "ep", lineId: 1 };
const listen = { ...flag, mediaTimeMs: 1200 };

it("holds desktop events while cloud work proceeds", async () => {
  const { queue, store, cloud, daemon, token, future, requests } = fixture();
  await queue.enqueue("heard", listen, { id: "h", ts: 1 });
  await queue.enqueue("flag", flag, { id: "f", ts: 2 });
  await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" });
  const known = vi.spyOn(cloud, "markKnown").mockResolvedValue({ ok: true });
  for (const other of [
    "",
    "invalid",
    jwt("bob", future),
    jwt("alice", future, 2),
  ]) {
    daemon.setAccountToken(other);
    await queue.drain(cloud, daemon);
    expect(requests).toHaveLength(0);
    expect((await store.getAll()).map((e) => e.id)).toEqual(["h", "f"]);
  }
  expect(known).toHaveBeenCalledTimes(1);
  daemon.setAccountToken(token);
  expect((await queue.drain(cloud, daemon)).posted).toBe(2);
  expect(await store.count()).toBe(0);
  for (const headers of requests) {
    expect(headers.get("authorization")).toBe("Bearer " + token);
    expect(headers.has("x-savi-account")).toBe(false);
  }
  expect(requests).toHaveLength(2);
});

it("holds expired events without breaking local playback", async () => {
  const { queue, cloud, daemon, requests } = fixture();
  const expired = jwt("alice", 1);
  cloud.setToken(expired);
  daemon.setAccountToken(expired);
  await queue.enqueue("flag", flag);
  expect((await queue.drain(cloud, daemon)).posted).toBe(0);
  await daemon.getJson("/v2/episodes");
  expect(requests).toHaveLength(1);
  expect(requests[0].get("authorization")).toBe("Bearer local-capability");
});

it("checks each event again after an in-flight account change", async () => {
  const { queue, cloud, daemon, requests, token, future } = fixture();
  daemon.setAccountToken(token);
  await queue.enqueue("heard", listen, { ts: 1 });
  await queue.enqueue("flag", flag, { ts: 2 });
  const post = daemon.postHeard.bind(daemon);
  vi.spyOn(daemon, "postHeard").mockImplementation(async (...args) => {
    const response = await post(...args);
    daemon.setAccountToken(jwt("bob", future));
    return response;
  });
  expect((await queue.drain(cloud, daemon)).posted).toBe(1);
  expect(requests).toHaveLength(1);
  expect(await queue.count()).toBe(1);
});

it("retries after trust arrives during the same owner's drain", async () => {
  const { queue, cloud, daemon, token, requests } = fixture();
  await queue.enqueue("flag", flag, { ts: 1 });
  await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" }, { ts: 2 });
  vi.spyOn(cloud, "markKnown").mockImplementation(async () => {
    expect(requests).toHaveLength(0);
    daemon.setAccountToken(token);
    await queue.drain(cloud, daemon);
    return { ok: true };
  });
  expect((await queue.drain(cloud, daemon)).posted).toBe(1);
  await vi.waitFor(async () => expect(await queue.count()).toBe(0));
  expect(requests).toHaveLength(1);
});

it("waits for heard and flag writes even when one fails", async () => {
  const { daemon, token } = fixture();
  daemon.setAccountToken(token);
  let finish!: (response: Response) => void;
  let fail!: (reason: Error) => void;
  daemon.setFetchFn(
    vi
      .fn()
      .mockReturnValueOnce(new Promise((r) => (finish = r)))
      .mockReturnValueOnce(new Promise((_, reject) => (fail = reject))),
  );
  const heard = daemon.postHeard(listen);
  const flagged = daemon.postFlag(flag).catch(() => null);
  daemon.setAccountToken("");
  const done = vi.fn();
  const settled = daemon.waitForPlaybackWrites().then(done);
  fail(Error("connection lost"));
  await flagged;
  expect(done).not.toHaveBeenCalled();
  finish(Response.json({ lemmas: 1 }));
  await heard;
  await settled;
  expect(done).toHaveBeenCalledTimes(1);
});

it.each([401, 403, 409])(
  "keeps playback ordered after HTTP %i and drains cloud rows",
  async (status) => {
    const { queue, store, cloud, daemon, token, future } = fixture();
    const fresh = jwt("alice", future, 2);
    const seen: string[] = [];
    daemon.setAccountToken(token);
    daemon.setFetchFn(async (input, init) => {
      const url = new URL(String(input));
      const auth = new Headers(init?.headers).get("authorization");
      if (url.pathname === "/v2/episodes") {
        expect(auth).toBe("Bearer local-capability");
        return Response.json({ episodes: [] });
      }
      expect(url.search).toBe("");
      seen.push(url.pathname);
      // LAN access can succeed even when the daemon rejects identity.
      if (auth === "Bearer local-capability") return Response.json({});
      if (auth !== "Bearer " + fresh) return Response.json({}, { status });
      return Response.json({ lemmas: 1, flagged: [] });
    });
    await queue.enqueue("heard", listen, { id: "h", ts: 1 });
    await queue.enqueue("flag", flag, { id: "f", ts: 2 });
    await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" }, { ts: 3 });
    const mark = vi.spyOn(cloud, "markKnown").mockResolvedValue({ ok: true });
    expect((await queue.drain(cloud, daemon)).posted).toBe(1);
    expect(mark).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["/v2/events/heard"]);
    expect((await store.getAll()).map((e) => e.id)).toEqual(["h", "f"]);
    await daemon.getJson("/v2/episodes");
    expect(daemon.audioUrl("ep")).toBe(
      "http://localhost:7777/v2/episodes/ep/audio?token=local-capability",
    );
    expect(daemon.token).toBe("local-capability");
    cloud.setToken(fresh);
    daemon.setAccountToken(fresh);
    expect((await queue.drain(cloud, daemon)).posted).toBe(2);
    expect(seen.slice(1)).toEqual(["/v2/events/heard", "/v2/events/flag"]);
    expect(await queue.count()).toBe(0);
  },
);

it("retries once if the session rotates during a denied write", async () => {
  const { queue, cloud, daemon, token, future } = fixture();
  const fresh = jwt("alice", future, 2);
  const attempts: (string | null)[] = [];
  daemon.setAccountToken(token);
  daemon.setFetchFn(async (_, init) => {
    attempts.push(new Headers(init?.headers).get("authorization"));
    if (attempts.length === 1) {
      cloud.setToken(fresh);
      daemon.setAccountToken(fresh);
      await queue.drain(cloud, daemon);
      return Response.json({}, { status: 401 });
    }
    return Response.json({ flagged: [] });
  });
  await queue.enqueue("flag", flag);
  await queue.drain(cloud, daemon);
  await vi.waitFor(async () => expect(await queue.count()).toBe(0));
  expect(attempts).toEqual(["Bearer " + token, "Bearer " + fresh]);
});

it("preserves order if trust arrives between two writes", async () => {
  const { queue, cloud, daemon, token } = fixture();
  const paths: string[] = [];
  daemon.setFetchFn(async (url) => {
    paths.push(new URL(String(url)).pathname);
    return Response.json({ lemmas: 1, flagged: [] });
  });
  await queue.enqueue("heard", listen, { ts: 1 });
  await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" }, { ts: 2 });
  await queue.enqueue("flag", flag, { ts: 3 });
  vi.spyOn(cloud, "markKnown").mockImplementation(async () => {
    daemon.setAccountToken(token);
    await queue.drain(cloud, daemon);
    return { ok: true };
  });
  await queue.drain(cloud, daemon);
  await vi.waitFor(async () => expect(await queue.count()).toBe(0));
  expect(paths).toEqual(["/v2/events/heard", "/v2/events/flag"]);
});

it("avoids retrying a rejected session during a cloud write", async () => {
  const { queue, cloud, daemon, token } = fixture();
  daemon.setAccountToken(token);
  let attempts = 0;
  daemon.setFetchFn(async () => {
    attempts++;
    return Response.json({}, { status: 401 });
  });
  await queue.enqueue("flag", flag, { ts: 1 });
  await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" }, { ts: 2 });
  vi.spyOn(cloud, "markKnown").mockImplementation(async () => {
    await queue.drain(cloud, daemon);
    return { ok: true };
  });
  await queue.drain(cloud, daemon);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(attempts).toBe(1);
  expect(await queue.count()).toBe(1);
});

it("retains missing lines without blocking other episodes", async () => {
  const { queue, store, cloud, daemon, token } = fixture();
  daemon.setAccountToken(token);
  const ids: string[] = [];
  daemon.setFetchFn(async (_, init) => {
    const { episodeId } = JSON.parse(String(init?.body));
    ids.push(episodeId);
    return Response.json({}, { status: episodeId === "ep" ? 404 : 200 });
  });
  const mark = vi.spyOn(cloud, "markKnown").mockResolvedValue({ ok: true });
  await queue.enqueue("heard", listen, { id: "h", ts: 1 });
  await queue.enqueue("flag", flag, { id: "f", ts: 2 });
  await queue.enqueue("flag", { ...flag, episodeId: "other" }, { ts: 3 });
  await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" }, { ts: 4 });
  expect((await queue.drain(cloud, daemon)).posted).toBe(2);
  expect(ids).toEqual(["ep", "other"]);
  expect(mark).toHaveBeenCalledTimes(1);
  expect((await store.getAll()).map((e) => e.id)).toEqual(["h", "f"]);
});
