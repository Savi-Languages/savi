import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const modulePath =
  "/@fs/" +
  fileURLToPath(
    new URL("../../../../packages/ui/src/lib/offlineQueue.ts", import.meta.url),
  ).replaceAll("\\", "/");

test("two reconnecting tabs deliver one offline subtitle exposure", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  // Exercise the same IndexedDB from two independent JS realms, without an
  // app's background sync racing the controlled reconnect.
  await context.route("**/queue-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Queue test</title>",
    }),
  );
  await Promise.all([page.goto("/queue-test"), other.goto("/queue-test")]);
  await page.evaluate(async (path) => {
    const { OfflineQueue, IndexedDbQueueStore } = await import(path);
    const queue = new OfflineQueue(new IndexedDbQueueStore(), () => "learner");
    await queue.enqueue("heardText", { lang: "es", text: "Una casa" });
  }, modulePath);

  let requests = 0;
  let firstRequest!: () => void;
  let finishFirst!: () => void;
  const started = new Promise<void>((done) => {
    firstRequest = done;
  });
  const release = new Promise<void>((done) => {
    finishFirst = done;
  });
  await context.route("**/queue-test-post", async (route) => {
    requests++;
    firstRequest();
    await release;
    await route.fulfill({ json: { lemmas: 2 } });
  });
  const drain = (tab: Page) =>
    tab.evaluate(async (path) => {
      const { OfflineQueue, IndexedDbQueueStore } = await import(path);
      const queue = new OfflineQueue(
        new IndexedDbQueueStore(),
        () => "learner",
      );
      const api = {
        token: "dev:learner",
        postHeardText: async (payload: unknown) =>
          (
            await fetch("/queue-test-post", {
              method: "POST",
              body: JSON.stringify(payload),
            })
          ).json(),
      };
      return queue.drain(api, api);
    }, modulePath);
  const first = drain(page);
  await started;
  let secondDone = false;
  const second = drain(other).finally(() => {
    secondDone = true;
  });
  try {
    // Release once the second tab has posted, returned, or queued for a lock.
    await expect
      .poll(
        async () =>
          secondDone ||
          requests === 2 ||
          (await other.evaluate(async () =>
            Boolean((await navigator.locks.query()).pending?.length),
          )),
      )
      .toBe(true);
  } finally {
    finishFirst();
    await Promise.all([first, second]);
  }
  expect(requests).toBe(1);
});

test("saving can recover from a temporary IndexedDB open failure", async ({
  page,
}) => {
  await page.route("**/queue-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Queue storage</title>",
    }),
  );
  await page.goto("/queue-test");
  const result = await page.evaluate(async (path) => {
    const { IndexedDbQueueStore } = await import(path);
    let attempts = 0;
    const store = new IndexedDbQueueStore({
      open(name: string, version: number) {
        attempts++;
        if (attempts > 1) return indexedDB.open(name, version);
        const request = {
          error: new DOMException("Storage temporarily busy", "UnknownError"),
          onerror: () => {},
        };
        queueMicrotask(() => request.onerror());
        return request;
      },
    });
    const first = await store.count().then(
      () => "opened",
      () => "failed",
    );
    await store.put({
      id: "offline-line",
      ts: 10,
      kind: "heardText",
      account: "learner",
      payload: { lang: "es", text: "Una casa" },
    });
    return { first, attempts, count: await store.count() };
  }, modulePath);
  expect(result).toEqual({ first: "failed", attempts: 2, count: 1 });
});

test("an idle queue releases its database when another tab upgrades", async ({
  page,
}) => {
  await page.route("**/queue-test", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<title>Queue storage</title>",
    }),
  );
  await page.goto("/queue-test");
  const saved = await page.evaluate(async (path) => {
    const { IndexedDbQueueStore } = await import(path);
    const store = new IndexedDbQueueStore();
    await store.put({
      id: "before-upgrade",
      ts: 1,
      kind: "flag",
      account: "learner",
      payload: { episodeId: "one", lineId: 0 },
    });
    return new Promise((resolve, reject) => {
      const upgrade = indexedDB.open("savi-player", 2);
      upgrade.onblocked = () => reject(Error("Older tab holds the queue"));
      upgrade.onerror = () => reject(upgrade.error);
      upgrade.onsuccess = () => {
        const db = upgrade.result;
        const tx = db.transaction("event_queue");
        const row = tx.objectStore("event_queue").get("before-upgrade");
        tx.oncomplete = () => {
          db.close();
          resolve(row.result?.id);
        };
      };
    });
  }, modulePath);
  expect(saved).toBe("before-upgrade");
});
