import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const manifest = JSON.parse(
  readFileSync(
    new URL(
      "../../../packages/ui/src/assets/reading-dictionary/manifest.json",
      import.meta.url,
    ),
    "utf8",
  ),
);

test(
  "downloads a verified dictionary, resolves a new compound offline, and " +
    "removes the pack",
  async ({ page }) => {
    test.setTimeout(90000);
    await page.goto("/qa/reading.html?expression=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page
      .getByRole("button", {
        name: "Download Japanese dictionary",
        exact: true,
      })
      .click();
    await expect(
      page.getByText("Japanese dictionary available offline", { exact: true }),
    ).toBeVisible({ timeout: 60000 });
    // A new page/worker must read the installed pack; both dictionary service
    // and asset downloads are unavailable.
    await page.route("**/jmdict-v1.bin", (route) => route.abort());
    await page.goto("/qa/reading.html?expression=1&studyOffline=1");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "屋根 (やね): look up", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "屋根裏", exact: true }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      page.getByText(/From your offline Japanese dictionary/),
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
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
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
  await page.route("**/jmdict-v1.bin", (route) =>
    route.fulfill({ status: 200, body: "invalid" }),
  );
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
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
    await page.route("**/jmdict-v1.bin", async (route) => {
      await gate;
      await route.abort().catch(() => {});
    });
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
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
      await page
        .getByRole("button", { name: "雨 (あめ): look up", exact: true })
        .first()
        .click();
      await expect(
        page.getByRole("dialog", { name: "雨", exact: true }),
      ).toContainText("rain", { timeout: 5000 });
      await page.getByRole("button", { name: "Close 雨", exact: true }).click();
      await page
        .getByRole("button", { name: "Reader settings", exact: true })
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
    await page.unroute("**/jmdict-v1.bin");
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
  await page.route("**/jmdict-v1.bin", (route) =>
    route.fulfill({ status: 200, body: Buffer.alloc(manifest.bytes) }),
  );
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Reader settings", exact: true }).click();
  await page.getByRole("button", { name: "Download Japanese dictionary", exact: true }).click();
  await expect(page.getByRole("button", { name: "Cancel dictionary download", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close Reader settings", exact: true }).click();
  try {
    await page.getByRole("button", { name: /^雨 \(あめ\)(?:, known)?: look up$/ }).first().click();
    await expect(page.getByRole("dialog", { name: "雨", exact: true })).toContainText("rain", { timeout: 5000 });
    await page.getByRole("button", { name: "Close 雨", exact: true }).click();
    await page.getByRole("button", { name: "Reader settings", exact: true }).click();
    await page.getByRole("button", { name: "Cancel dictionary download", exact: true }).click();
    await expect(page.getByText(/Dictionary download cancelled/)).toBeVisible();
  } finally { release(); }
  await page.unroute("**/jmdict-v1.bin");
  await page.getByRole("button", { name: "Retry dictionary download", exact: true }).click();
  await expect(page.getByText("Japanese dictionary available offline", { exact: true })).toBeVisible({ timeout: 30000 });
});

test("a same-size corrupted pack is rejected before installation", async ({ page }) => {
  await page.route("**/jmdict-v1.bin", route => route.fulfill({ status: 200, body: Buffer.alloc(manifest.bytes) }));
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Reader settings", exact: true }).click();
  await page.getByRole("button", { name: "Download Japanese dictionary", exact: true }).click();
  await expect(page.getByText(/Dictionary verification failed/)).toBeVisible();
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
  await page.getByRole("button", { name: /^雨 \(あめ\)(?:, known)?: look up$/ }).click();
  await expect(page.getByRole("dialog", { name: "雨", exact: true })).toContainText("rain");
});
