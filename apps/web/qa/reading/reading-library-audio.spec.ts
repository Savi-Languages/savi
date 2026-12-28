import { expect, test } from "@playwright/test";

test(
  "library filters reuse audio " + "availability within the current account",
  async ({ page }) => {
    const ids = [
      "82295151-5404-4e19-8c97-d806632c4771",
      "9db78a54-82ce-4c42-88d5-a32cd0de2a12",
    ];
    await page.addInitScript((bookIds) => {
      const entries = bookIds.map((id, i) => ({
        document: {
          id,
          title: ["Local book", "Linked book"][i],
          lang: "ja",
          sentences: [{ text: "雨。" }],
        },
        progress: {
          sentence: 0,
          audioMs: 0,
          bookmarks: [],
          archived: false,
          finished: false,
          audioFileId: i ? "drive" : null,
        },
        version: 1,
        updatedAtMs: i + 1,
      }));
      localStorage.setItem("savi.qa.reading.remote", JSON.stringify(entries));
      const read = IDBObjectStore.prototype.getAllKeys;
      IDBObjectStore.prototype.getAllKeys = function (...args) {
        const range = args[0];
        if (
          range instanceof IDBKeyRange &&
          typeof range.lower === "string" &&
          range.lower.endsWith(":audio:")
        ) {
          const data = document.documentElement.dataset;
          data.audioPrefix = range.lower;
          data.audioScans = String(Number(data.audioScans || 0) + 1);
        }
        return read.apply(this, args);
      };
    }, ids);
    await page.goto("/qa/reading.html");
    const local = page.getByRole("button", { name: /Local book/ });
    const linked = page.getByRole("button", { name: /Linked book/ });
    await expect(local.locator("strong")).toHaveText("Local book");
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-audio-scans",
      /.+/,
    );
    await page.getByRole("button", { name: "Book display" }).click();
    await page.getByRole("switch", { name: "Show details" }).click();
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(local).toContainText("Text only");
    await expect(linked).toContainText("Audio linked from Drive");
    const search = page.getByRole("searchbox", {
      name: "Search reading library",
    });
    await search.fill("Linked");
    await expect(local).toHaveCount(0);
    await search.fill("");
    await expect(local).toContainText("Text only");
    await expect(page.locator("html")).toHaveAttribute("data-audio-scans", "1");
    await page.evaluate(async ([first, second]) => {
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("savi-reading-cache");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("cache", "readwrite");
          const store = tx.objectStore("cache");
          const prefix = document.documentElement.dataset.audioPrefix!;
          const audio = { bytes: new ArrayBuffer(8), type: "audio/wav" };
          store.put(audio, prefix + first);
          store.put(audio, "account:other:audio:" + second);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
      window.dispatchEvent(new Event("online"));
    }, ids);
    await expect(local).toContainText("Audio on this device");
    await expect(linked).toContainText("Audio linked from Drive");
  },
);
