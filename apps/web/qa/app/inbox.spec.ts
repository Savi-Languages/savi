import { expect, test, type Page } from "@playwright/test";

async function openInbox(page: Page, article = false) {
  await page.goto(
    "/qa/reading.html?shows&library" + (article ? "&article" : ""),
  );
  await page
    .getByRole("button", { name: "Import", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Immersion inbox/ }).click();
}

test("article QA uses a local sample without a network transport", async ({
  page,
}) => {
  const external: string[] = [];
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await openInbox(page, true);
  await page.getByRole("button", { name: "Read a public article" }).click();
  await page
    .getByLabel("Public article URL")
    .fill("https://ja.wikipedia.org/wiki/紙の月");
  await page.getByRole("button", { name: "Allow once and read" }).click();
  await expect(page.getByLabel(/Select a passage/)).toHaveValue(
    "月が昇った。風が吹いた。",
  );
  await page.getByRole("button", { name: "Turn off and close" }).click();
  expect(external).toEqual([]);
});

test("article opt-in keeps a selection and its source local", async ({
  page,
  context,
}, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const host = "https://ja.wikipedia.org";
  const title = "紙の月";
  const source = host + "/wiki/" + encodeURIComponent(title);
  const selection = "月が昇った。";
  const extract =
    selection +
    "風が吹いた。\n<script>never()</script>" +
    '<img src="https://example.test/image">';
  const requests: string[] = [];
  const other: string[] = [];
  const secrets: string[] = [];
  await context.addCookies([{ name: "synthetic", value: "test", url: host }]);
  await page.route(/^https?:/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.hostname === "127.0.0.1") return route.continue();
    if (url.origin !== host || url.pathname !== "/w/api.php") {
      other.push(url.origin);
      return route.abort();
    }
    const headers = await request.allHeaders();
    for (const name of ["authorization", "cookie", "referer"]) {
      if (headers[name]) secrets.push(name);
    }
    requests.push(url.searchParams.get("titles") ?? "");
    const cors = { "Access-Control-Allow-Origin": "*" };
    if (requests.length === 1) {
      return route.fulfill({
        status: 403,
        headers: cors,
        contentType: "text/html",
        body: "Sign in",
      });
    }
    return route.fulfill({
      headers: cors,
      json: { query: { pages: [{ pageid: 11, ns: 0, title, extract }] } },
    });
  });
  // Exercise browser credential and redirect handling inside the route above.
  await page.addInitScript(() => {
    Object.defineProperty(window, "qaArticleRequest", {
      value: window.fetch.bind(window),
    });
  });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const start = async () => {
    await button("Read a public article").press("Enter");
    const input = page.getByLabel("Public article URL");
    await expect(input).toHaveValue("");
    await input.fill(host + "/wiki/Special:UserLogin");
    await expect(button("Allow once and read")).toBeDisabled();
    await input.fill(source);
    await expect(button("Allow once and read")).toBeEnabled();
  };
  await openInbox(page, true);
  await start();
  expect(requests).toEqual([]);
  await button("Allow once and read").click();
  const handoff = page.getByRole("link", { name: "Open in browser" });
  await expect(handoff).toHaveAttribute("href", source);
  await expect(handoff).toHaveAttribute("rel", "noopener noreferrer");
  await button("Back to inbox").click();
  await expect(page.getByText("Pending (0)")).toBeVisible();

  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      document.documentElement.dataset.coast = theme;
    }, theme);
    await start();
    await button("Allow once and read").click();
    const article = page.getByLabel(/Select a passage/);
    await expect(article).toHaveValue(extract);
    await expect(
      page.locator(".coast-article img, .coast-article script"),
    ).toHaveCount(0);
    await expect(button("Save selection")).toBeDisabled();
    await article.focus();
    await expect(article).toBeFocused();
    await article.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(0, 0),
    );
    for (const _letter of selection) await article.press("Shift+ArrowRight");
    const selected = () =>
      article.evaluate((el: HTMLTextAreaElement) =>
        el.value.slice(el.selectionStart, el.selectionEnd),
      );
    await expect.poll(selected).toBe(selection);
    await article.press("Shift+ArrowLeft");
    await expect.poll(selected).toBe(selection.slice(0, -1));
    await article.press("Shift+ArrowRight");
    await expect.poll(selected).toBe(selection);
    await expect(button("Save selection")).toBeEnabled();
    await page.screenshot({
      path: info.outputPath("article-" + theme + ".png"),
      animations: "disabled",
    });
    const width = await button("Turn off and close").evaluate((el) => {
      const previous = el.textContent;
      try {
        el.textContent = "End reading access and return to the inbox";
        const panel = el.closest("dialog")!;
        return Math.max(
          panel.scrollWidth - panel.clientWidth,
          el.scrollWidth - el.clientWidth,
        );
      } finally {
        el.textContent = previous;
      }
    });
    expect(width).toBeLessThanOrEqual(1);
    await button("Save selection").click();
    await expect(page.locator(".coast-excerpt")).toHaveText(selection);
    await expect(page.getByText("Source · " + source)).toBeVisible();
    await button("Keep in inbox").click();
    await expect(page.getByText("Pending (1)")).toBeVisible();
  }
  await openInbox(page, true);
  await page.getByRole("button", { name: /^Article.txt/ }).click();
  await expect(page.locator(".coast-excerpt")).toHaveText(selection);
  await expect(page.getByText("Source · " + source)).toBeVisible();
  await button("Review import").click();
  await button("Add to my library").click();
  const book = page.getByRole("article", { name: "Book text" });
  await expect(book).toContainText(selection);
  await expect(book).not.toContainText("wikipedia.org");
  await expect(book).not.toContainText("風が吹いた");
  await openInbox(page, true);
  await expect(page.getByText("Pending (1)")).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^Article.txt/ }),
  ).toContainText(source);
  await button("Remove Article.txt").click();
  await expect(page.getByText("Pending (0)")).toBeVisible();
  expect(requests).toEqual([title, title, title]);
  expect(secrets).toEqual([]);
  expect(other).toEqual([]);
});

test("inbox keeps links private until import", async ({ page }, info) => {
  const remote: string[] = [];
  await page.route("https://example.test/**", (route) => {
    remote.push(route.request().url());
    return route.abort();
  });
  const open = () => openInbox(page);
  await open();
  const link = "https://example.test/video";
  const add = async () => {
    await page.getByLabel("Link or text").fill(link);
    await page.getByRole("button", { name: "Save in inbox" }).click();
    await expect(page.getByText("Pending (1)")).toBeVisible();
  };
  await add();
  const saved = page.locator(".coast-inbox time");
  await expect(saved).toContainText("Saved");
  const capturedAt = await saved.getAttribute("datetime");
  expect(Date.parse(capturedAt!)).toBeGreaterThan(0);
  await open();
  await add();
  const pending = page.getByRole("button", { name: /^Link.txt/ });
  await expect(saved).toHaveAttribute("datetime", capturedAt!);
  await pending.focus();
  await pending.press("Enter");
  await expect(saved).toHaveAttribute("datetime", capturedAt!);
  await expect(page.getByText(link)).toBeVisible();
  await page.screenshot({ path: info.outputPath("inbox.png") });
  await page.getByRole("button", { name: "Keep in inbox" }).click();
  await page.getByRole("button", { name: "Remove Link.txt" }).click();
  await expect(page.getByText("Pending (0)")).toBeVisible();
  expect(remote).toEqual([]);
  await page.getByLabel("Link or text").fill("今日は晴れです。");
  await page.getByRole("button", { name: "Save in inbox" }).click();
  await page.getByRole("button", { name: /^Passage.txt/ }).click();
  await page.getByRole("button", { name: "Review import" }).click();
  await expect(page.getByLabel("Text or aligned transcript")).toBeDisabled();
  await expect(
    page.getByRole("button", { name: "Paste", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
  await open();
  await expect(page.getByText("Pending (0)")).toBeVisible();
});

test("light inbox shows long sources and dates offline", async ({
  page,
  context,
  browserName,
}, info) => {
  await page.addInitScript(() =>
    localStorage.setItem("soak.appearance", "light"),
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openInbox(page);
  await expect(page.locator("html")).toHaveAttribute("data-coast", "light");
  const name = "夕暮れ".repeat(27) + ".srt";
  // WebKit's offline switch also disables reads of in-memory File objects.
  // Block HTTP directly, just as the offline library playback test does.
  await page.route(/^https?:/, (route) => route.abort("internetdisconnected"));
  if (browserName !== "webkit") await context.setOffline(true);
  else
    await page.evaluate(() => {
      Object.defineProperty(navigator, "onLine", { value: false });
      window.dispatchEvent(new Event("offline"));
    });
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);
  const blocked = await page.evaluate(() =>
    fetch("/qa/inbox-offline-check").then(
      () => false,
      () => true,
    ),
  );
  expect(blocked).toBe(true);
  await page.getByLabel("Choose a file").setInputFiles({
    name,
    mimeType: "application/x-subrip",
    buffer: Buffer.from("1\n00:00:00,000 --> 00:00:01,000\n夕暮れ"),
  });
  const row = page.getByRole("button", { name: /^夕暮れ/ });
  await row.focus();
  const time = row.locator("time");
  await time.scrollIntoViewIfNeeded();
  await expect(time).toBeInViewport();
  await expect(row).toContainText("Subtitles");
  await expect(
    page.getByRole("button", { name: "Remove " + name }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("light-list.png") });
  await row.press("Enter");
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByRole("heading", { name })).toBeFocused();
  await expect(page.locator(".coast-inbox time")).toBeInViewport();
  await expect(page.getByText(/00:00:01,000/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("light-review.png") });
  await page.getByRole("button", { name: "Keep in inbox" }).press("Enter");
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
});

test("unreadable files can be retried or removed before saving", async ({
  page,
}) => {
  await openInbox(page);
  const interrupt = async (name: string) => {
    await page.evaluate(() => {
      const read = File.prototype.arrayBuffer;
      File.prototype.arrayBuffer = function () {
        File.prototype.arrayBuffer = read;
        return Promise.reject(new DOMException("I/O", "NotReadableError"));
      };
    });
    await page.getByLabel("Choose a file").setInputFiles({
      name,
      mimeType: "text/plain",
      buffer: Buffer.from("Synthetic interrupted read"),
    });
    await expect(page.getByRole("alert")).toContainText(name);
    await expect(page.getByText("Pending (0)")).toBeVisible();
  };
  await interrupt("Discard.txt");
  await page.getByRole("button", { name: "Remove Discard.txt" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await interrupt("Keep.txt");
  await page.getByRole("button", { name: "Retry Keep.txt" }).click();
  await expect(page.getByText("Pending (1)")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await openInbox(page);
  await expect(page.getByText("Pending (1)")).toBeVisible();
  await page.getByRole("button", { name: /^Keep.txt/ }).click();
  await expect(page.getByText("Synthetic interrupted read")).toBeVisible();
});

test("a failed delete rolls back in IndexedDB and can be retried", async ({
  page,
}) => {
  await openInbox(page);
  const content = "Synthetic text saved for review.";
  await page.getByLabel("Link or text").fill(content);
  await page.getByRole("button", { name: "Save in inbox" }).click();
  await expect(page.getByText("Pending (1)")).toBeVisible();
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      if (typeof key === "string" && key.includes(":inbox:item:")) {
        IDBObjectStore.prototype.delete = original;
        throw Error("Synthetic interrupted delete");
      }
      return original.call(this, key);
    };
  });
  const remove = page.getByRole("button", { name: "Remove Passage.txt" });
  await remove.click();
  await expect(page.getByText("Synthetic interrupted delete")).toBeVisible();
  await openInbox(page);
  await page.getByRole("button", { name: /^Passage.txt/ }).click();
  await expect(page.getByText(content)).toBeVisible();
  await page.getByRole("button", { name: "Keep in inbox" }).click();
  await remove.click();
  await expect(page.getByText("Pending (0)")).toBeVisible();
  await openInbox(page);
  await expect(remove).toHaveCount(0);
});

test("adding a file leaves unfinished text in the inbox composer", async ({
  page,
}) => {
  await openInbox(page);
  const composer = page.getByLabel("Link or text");
  await composer.fill("A separate thought.");
  await page.getByLabel("Choose a file").setInputFiles({
    name: "Other.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("The file contents."),
  });
  await expect(page.getByText("Pending (1)")).toBeVisible();
  await expect(composer).toHaveValue("A separate thought.");
  await page.getByRole("button", { name: "Save in inbox" }).click();
  await expect(page.getByText("Pending (2)")).toBeVisible();
  await expect(composer).toHaveValue("");
  await openInbox(page);
  await page.getByRole("button", { name: /^Passage.txt/ }).click();
  await expect(page.getByText("A separate thought.")).toBeVisible();
});

test("screenshot import needs a transcript and approval", async ({
  page,
}, info) => {
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await openInbox(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 300;
    canvas.height = 64;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#faf6ed";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#222";
    context.font = "20px sans-serif";
    context.fillText("A word on a page.", 12, 38);
    return canvas.toDataURL().split(",")[1];
  });
  await page.getByLabel("Choose a file").setInputFiles({
    name: "Screenshot_" + "123456789".repeat(9) + ".png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  const row = page.getByRole("button", { name: /^Screenshot_/ });
  await expect(row).toBeVisible();
  const fits = () =>
    page.evaluate(
      () =>
        document.documentElement.scrollWidth <= window.innerWidth &&
        Array.from(document.querySelectorAll(".coast-inbox button")).every(
          (button) => button.getBoundingClientRect().right <= window.innerWidth,
        ),
    );
  await page.screenshot({ path: info.outputPath("list.png") });
  await expect.poll(fits).toBe(true);
  await expect(row.locator("time")).toBeVisible();
  await row.locator("time").scrollIntoViewIfNeeded();
  await expect(row.locator("time")).toBeInViewport();
  const remove = page.getByRole("button", { name: /^Remove Screenshot_/ });
  expect(
    await remove.evaluate((button) => {
      const range = document.createRange();
      range.selectNodeContents(button);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  await row.click();
  const image = page.getByRole("img", { name: "Shared screenshot" });
  await expect(image).toHaveJSProperty("naturalWidth", 300);
  const review = page.getByRole("button", { name: "Review import" });
  await expect(review).toBeDisabled();
  const text = page.getByLabel("Text from screenshot");
  await text.fill("   ");
  await expect(review).toBeDisabled();
  await text.fill("A word on a page.");
  await expect.poll(fits).toBe(true);
  await page.screenshot({ path: info.outputPath("screenshot.png") });
  await review.click();
  await expect(page.getByText("Screenshot.txt", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toContainText(
    "A word on a page.",
  );
  await openInbox(page);
  await expect(page.getByText("Pending (0)")).toBeVisible();
});
