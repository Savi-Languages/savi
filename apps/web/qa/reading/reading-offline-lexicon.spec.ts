import { rainLookup, roofLookup } from "../readingLookups";
import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
// Development serves the source name. Release builds add a content hash.
// Vite also serves a script at the asset URL with ?import&url.
// Intercept only the binary, so a failed download still boots the app.
const packUrl = /\/jmdict-v1(?:-[\w-]+)?\.bin(?:\?(?!import(?:&|$)).*)?$/;
const manifest = JSON.parse(
  readFileSync(
    new URL(
      "../../../../packages/ui/src/assets/reading-dictionary/manifest.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

async function installDictionary(page: Page) {
  await page.goto("/qa/reading.html?expression=1");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Offline Japanese dictionary", { exact: true }).click();
  await page
    .getByRole("button", {
      name: "Download Japanese dictionary",
      exact: true,
    })
    .click();
  await expect(
    page.getByText("Japanese dictionary available offline", { exact: true }),
  ).toBeVisible({ timeout: 60000 });
}

test("Review reads the installed dictionary offline without grading", async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await installDictionary(page);
  await page.route(packUrl, (route) => route.abort());
  await page.goto("/qa/");
  await page.getByRole("button", { name: "Antihero", exact: true }).click();
  await page.getByRole("button", { name: /Review Antihero/ }).click();
  // Keep localhost available for Vite to boot the worker in this new page.
  await page.evaluate(() =>
    Object.defineProperty(navigator, "onLine", { value: false }),
  );
  await page.getByRole("button", { name: "Show answer" }).click();
  const definition = page.getByRole("complementary", {
    name: "Word definition",
  });
  const offline = definition.getByText("Offline dictionary", { exact: true });
  await page.getByRole("button", { name: "Look up 秩序" }).click();
  await expect(offline).toBeVisible({ timeout: 30000 });
  await expect(definition).toContainText(/order/i);
  await page.context().setOffline(true);
  const credit = page.getByRole("button", { name: "Look up 信用" });
  await credit.focus();
  await expect(definition).toContainText(/trust|credit/i);
  await expect(offline).toBeVisible();
  await offline.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await expect
    .poll(() =>
      offline.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return el.contains(
          document.elementFromPoint(x + width / 2, y + height / 2),
        );
      }),
    )
    .toBe(true);
  await page.screenshot({ path: info.outputPath("review-offline.png") });
  await page.keyboard.press("Escape");
  await expect(definition).toBeHidden();
  await expect(credit).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Item 1 of 2", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Review again soon/ }),
  ).toBeVisible();
});

test(
  "downloads a verified dictionary, resolves a new compound offline, and " +
    "removes the pack",
  async ({ page }) => {
    test.setTimeout(90000);
    await installDictionary(page);
    // A new page/worker must read the installed pack; both dictionary service
    // and asset downloads are unavailable.
    await page.route(packUrl, (route) => route.abort());
    await page.goto("/qa/reading.html?expression=1&studyOffline=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", roofLookup).click();
    await expect(
      page.getByRole("dialog", { name: "屋根裏", exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      page.getByText("Offline dictionary", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("dialog").getByText(/attic/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Play word", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".reading-quote .reading-selected-word"),
    ).toHaveCount(2);
    await page
      .getByRole("button", { name: "Look up only 屋根", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "屋根", exact: true }),
    ).toContainText("roof");
    await expect(
      page.locator(".reading-quote .reading-selected-word"),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Close 屋根", exact: true }).click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page
      .getByText("Offline Japanese dictionary", { exact: true })
      .click();
    await page
      .getByRole("button", { name: "Remove offline dictionary", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Download Japanese dictionary",
        exact: true,
      }),
    ).toBeVisible();
  },
);

test("a broken dictionary download gives a recoverable error", async ({
  page,
}) => {
  await page.route(packUrl, (route) =>
    route.fulfill({ status: 200, body: "invalid" }),
  );
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Offline Japanese dictionary", { exact: true }).click();
  await page
    .getByRole("button", { name: "Download Japanese dictionary", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "Retry dictionary download",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText(/download was incomplete/)).toBeVisible();
  await expect(
    page.getByText("Japanese dictionary available offline", { exact: true }),
  ).toBeHidden();
});

test(
  "a slow download does not block online lookup and can be cancelled and " +
    "retried",
  async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(packUrl, async (route) => {
      await gate;
      await route.abort().catch(() => {});
    });
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page.getByRole("button", { name: "Book options" }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page
      .getByText("Offline Japanese dictionary", { exact: true })
      .click();
    await page
      .getByRole("button", {
        name: "Download Japanese dictionary",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Cancel dictionary download",
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();
    try {
      await page.getByRole("button", rainLookup).first().click();
      await expect(
        page.getByRole("dialog", { name: "雨", exact: true }),
      ).toContainText("rain", { timeout: 5000 });
      await page.getByRole("button", { name: "Close 雨", exact: true }).click();
      await page.getByRole("button", { name: "Book options" }).click();
      await page
        .getByRole("button", { name: "Reader settings", exact: true })
        .click();
      await page
        .getByText("Offline Japanese dictionary", { exact: true })
        .click();
      await page
        .getByRole("button", {
          name: "Cancel dictionary download",
          exact: true,
        })
        .click();
      await expect(
        page.getByText(/Dictionary download cancelled/),
      ).toBeVisible();
    } finally {
      release();
    }
    await page.unroute(packUrl);
    await page
      .getByRole("button", { name: "Retry dictionary download", exact: true })
      .click();
    await expect(
      page.getByText("Japanese dictionary available offline", { exact: true }),
    ).toBeVisible({ timeout: 30000 });
  },
);

test("a same-size corrupted pack is rejected before installation", async ({
  page,
}) => {
  await page.route(packUrl, (route) =>
    route.fulfill({ status: 200, body: Buffer.alloc(manifest.bytes) }),
  );
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Offline Japanese dictionary", { exact: true }).click();
  await page
    .getByRole("button", { name: "Download Japanese dictionary", exact: true })
    .click();
  // The worker must receive and hash the entire pack before rejecting it.
  await expect(page.getByText(/Dictionary verification failed/)).toBeVisible({
    timeout: 30000,
  });
  await expect(
    page.getByText("Japanese dictionary available offline", { exact: true }),
  ).toBeHidden();
});

test("blocked workers preserve online dictionary lookup", async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class {
      constructor() {
        throw Error("QA worker blocked");
      }
    } as unknown as typeof Worker;
  });
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", rainLookup).click();
  await expect(
    page.getByRole("dialog", { name: "雨", exact: true }),
  ).toContainText("rain");
});

test(
  "a delayed expression suggestion " +
    "preserves a range already being " +
    "edited",
  async ({ page }) => {
    test.setTimeout(90000);
    await page.addInitScript(() => {
      const WorkerImpl = window.Worker;
      window.Worker = class extends WorkerImpl {
        postMessage(
          data: { id: number; type: string },
          ...transfer: unknown[]
        ) {
          if (data.type !== "longest") {
            Reflect.apply(WorkerImpl.prototype.postMessage, this, [
              data,
              ...transfer,
            ]);
            return;
          }
          document.documentElement.dataset.qaPrefixPending = "true";
          window.addEventListener(
            "qa-release-prefix",
            () => {
              this.dispatchEvent(
                new MessageEvent("message", {
                  data: {
                    id: data.id,
                    result: {
                      lang: "ja",
                      term: "屋根裏",
                      entries: [
                        {
                          kanji: [],
                          readings: ["やねうら"],
                          senses: [{ pos: [], glosses: ["attic"] }],
                        },
                      ],
                    },
                  },
                }),
              );
            },
            { once: true },
          );
        }
      } as typeof Worker;
    });
    await page.goto("/qa/reading.html?expression=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    // The prefix reply is held below, but this is an installed dictionary.
    await page.getByRole("button", { name: "Book options" }).click();
    await page.getByRole("button", { name: "Reader settings" }).click();
    await page
      .getByText("Offline Japanese dictionary", { exact: true })
      .click();
    await page
      .getByRole("button", { name: "Download Japanese dictionary" })
      .click();
    await expect(
      page.getByRole("button", { name: "Remove offline dictionary" }),
    ).toBeVisible({ timeout: 60000 });
    await page.getByRole("button", { name: "Close Reader settings" }).click();
    await page.getByRole("button", roofLookup).click();
    const dialog = page.getByRole("dialog", { name: "屋根", exact: true });
    await expect(page.locator("html")).toHaveAttribute(
      "data-qa-prefix-pending",
      "true",
    );
    await dialog.getByText("Choose a word or phrase", { exact: true }).click();
    const selection = page.getByRole("dialog", { name: "Select a phrase" });
    const character = selection.getByRole("button", {
      name: "Character 2: 根",
      exact: true,
    });
    await character.click();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("qa-release-prefix")),
    );
    await expect(character).toHaveAttribute("aria-pressed", "true");
    await expect(selection.locator(".coast-range-preview strong")).toHaveText(
      "根",
    );
    await page.keyboard.press("Escape");
    await expect(
      dialog.getByText("Show examples and AI explanation", { exact: true }),
    ).toBeVisible();
  },
);
