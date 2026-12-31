import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

// The production editor and note writer run against an in-memory bridge.
// No account, site, capture permission, server or external export is needed.
export async function clipEditor(browser, expect, width, screenshot) {
  const dir = resolve("apps/extension");
  const { build } = createRequire(resolve(dir, "package.json"))("esbuild");
  const bundle = await build({
    absWorkingDir: dir,
    entryPoints: ["qa/clip-editor/fixture.jsx"],
    alias: { "@": resolve(dir, "src") },
    define: { "process.env.NODE_ENV": '"production"' },
    platform: "browser",
    bundle: true,
    write: false,
    jsx: "automatic",
    minify: true,
    logLimit: 4,
    loader: {
      ".svg": "dataurl",
      ".png": "dataurl",
      ".woff2": "dataurl",
      ".css": "empty",
    },
  });
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(25000);
  const base = "https://clips.test/";
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === base)
      return route.fulfill({
        contentType: "text/html",
        body:
          '<!doctype html><meta charset="utf-8"><div id="root"></div>' +
          '<script src="/editor.js"></script>',
      });
    if (url === base + "editor.js")
      return route.fulfill({
        contentType: "application/javascript",
        body: bundle.outputFiles[0].text,
      });
    errors.push("Unexpected request");
    return route.abort();
  });
  const open = page.getByRole("button", {
    name: "Save Soak notes",
    exact: true,
  });
  const all = () => page.evaluate(() => window.savedNotes());
  try {
    await page.goto(base);
    await page.waitForFunction(() => window.editorReady);
    await page.evaluate(() => window.openEditor());
    await expect(page.getByRole("dialog").first()).toBeVisible();
    await expect(open).toHaveCount(0);
    await page.evaluate(() => window.openEditor("edit"));
    await expect(open).toBeVisible();
    await page
      .getByLabel("Subtitle Track 1", { exact: true })
      .first()
      .fill("Edited context");
    await page.getByLabel("Subtitle Track 2", { exact: true }).first().fill("");
    await page.evaluate(() => window.emit({ command: "rewind" }));
    await page.waitForFunction(() => !!window.saved);
    const rec = await page.evaluate(() => window.saved);
    assert.deepEqual(rec.timestampInterval, [0, 2000]);
    assert.equal(rec.editorFields.track1, "Edited context");
    assert.equal(rec.editorFields.track2, "");
    assert.deepEqual(rec.editorFields.tags, ["QA"]);
    await page.evaluate(() => window.openEditor("review", true));
    await open.click();
    const dialog = page.getByRole("dialog").last();
    await dialog
      .getByRole("checkbox", { name: "One note per selected subtitle" })
      .check();
    await dialog.getByRole("button", { name: "Preview notes" }).click();
    await expect(dialog.getByText("0 of 2 saved")).toBeVisible();
    await expect(dialog.getByText("Track 1 · Edited context")).toHaveCount(2);
    assert.equal(await page.evaluate(() => window.savedNotes().length), 0);
    await expect(
      dialog.getByRole("img", { name: "Clip screenshot" }),
    ).toHaveCount(0);
    await dialog.getByRole("button", { name: "Save to Soak" }).click();
    await expect(dialog.getByText("2 of 2 saved")).toBeVisible();
    const saved = await page.evaluate(() => window.savedNotes());
    assert.deepEqual(
      saved.map((x) => [x.note.text, x.note.start, x.note.end, x.note.track]),
      [
        ["Line one", 400, 1000, 0],
        ["Line two", 1100, 1900, 1],
      ],
    );
    assert(
      saved.every(
        (x) =>
          x.note.tracks[0] === "Edited context" &&
          x.note.tracks[1] === "" &&
          x.note.tags[0] === "QA",
      ),
    );

    assert(saved.every((row) => !row.note.media));
    const action = (name) => dialog.getByRole("button", { name, exact: true });
    const reopen = async () => {
      await open.click();
      await dialog
        .getByRole("checkbox", { name: "One note per selected subtitle" })
        .check();
      const image = dialog.getByRole("checkbox", { name: /Image or video/ });
      await expect(image).not.toBeChecked();
      await expect(
        dialog.getByRole("checkbox", { name: /Audio unavailable/ }),
      ).toBeDisabled();
      await image.check();
      await action("Preview notes").click();
      const screenshots = dialog.getByRole("img", { name: "Clip screenshot" });
      await expect(screenshots).toHaveCount(2);
      await screenshots.first().evaluate((el) => el.decode());
      const width = await screenshots.first().evaluate((el) => el.width);
      assert(width > 0 && width <= 144);
      await expect(dialog.getByText("0 of 2 saved")).toBeVisible();
    };
    await action("Close").click();
    await reopen();
    await action("Cancel").click();
    const safe = await page.evaluate(
      () =>
        window.received.every(
          (msg) => !JSON.stringify(msg).includes("base64"),
        ) &&
        window.received.some((msg) => msg.attachments?.includes("image")) &&
        window.received.at(-1)?.op === "discard",
    );
    assert(safe);
    assert.deepEqual(await all(), saved);
    await reopen();
    await dialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: "Create a separate note" }).click();
    await action("Save to Soak").click();
    await expect(dialog.getByText("2 of 2 saved")).toBeVisible();
    const copied = await all();
    assert.equal(copied.length, 3);
    assert.equal(copied[0].note.media, undefined);
    assert.equal(copied[2].note.media[0].mime, "image/jpeg");
    await action("Close").click();
    await reopen();
    await expect(dialog.getByText(/2 saved notes match/)).toBeVisible();
    await dialog.getByRole("combobox").first().click();
    await page.getByRole("option", { name: /^Copy ·/ }).click();
    await expect(
      dialog.getByText("Saved image or video will be replaced."),
    ).toHaveCount(2);
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (screenshot) await screenshot(page, width);
    await action("Save to Soak").click();
    await expect(dialog.getByText("2 of 2 saved")).toBeVisible();
    const changed = await all();
    assert.equal(changed.length, 3);
    assert.deepEqual(changed[0], copied[0]);
    assert.notEqual(changed[2].revision, copied[2].revision);
    assert.equal(changed[2].copyId, copied[2].copyId);
    const external = await page.evaluate(() =>
      window.external.map((m) => m.body?.action),
    );
    assert(!external.some((action) => /^(add|update|store|gui)/i.test(action)));
    assert.deepEqual(errors, []);
    console.log(
      "Clip editor passed",
      width,
      "px, media choice, expiry, cancel, batch, copy and selected update",
    );
  } catch (error) {
    console.error(
      errors.slice(0, 3),
      (
        await page
          .locator("body")
          .innerText()
          .catch(() => "")
      ).slice(-580),
    );
    throw error;
  } finally {
    await page.close();
  }
}

// Invoked only in extension-browser's fresh, network-blocked Chromium profile.
export async function savedClipProfile(page, expect) {
  const button = page.getByRole("button", {
    name: "My clip notes",
    exact: true,
  });
  await button.click();
  await expect(page.getByText("Sign in to see your notes.")).toBeVisible();
  const owner = "synthetic-clip-test";
  const key =
    "soak.clip." + JSON.stringify([owner, "fixture", "QA", 0, 450, 0]);
  try {
    await page.evaluate(
      async ({ owner, key }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 48;
        canvas.height = 32;
        const image = canvas.toDataURL("image/png").split(",")[1];
        const note = {
          collection: "QA",
          format: "Sentence",
          tags: ["Synthetic"],
          word: "",
          text: "Synthetic cue",
          definition: "Morning",
          tracks: ["Synthetic cue"],
          start: 0,
          end: 450,
          track: 0,
          fields: { Front: "Synthetic cue", Back: "Morning" },
          media: [{ slot: "image", mime: "image/png", base64: image }],
        };
        await chrome.storage.local.set({
          saviAccount: { userId: owner },
          [key]: { source: "fixture", revision: "synthetic", note },
        });
      },
      { owner, key },
    );
    const image = page.getByRole("img", { name: "Clip screenshot" });
    await expect(image).toBeVisible();
    await image.evaluate((el) => el.decode());
    await expect(page.getByText("Front · Synthetic cue")).toBeVisible();
    await page.evaluate(() =>
      chrome.storage.local.set({ saviAccount: { userId: "synthetic-other" } }),
    );
    await expect(
      page.getByText("No clip notes on this device yet."),
    ).toBeVisible();
    await expect(image).toHaveCount(0);
    await expect(page.getByText("Front · Synthetic cue")).toHaveCount(0);
    console.log("Packaged clip screenshot cleared on account switch");
  } finally {
    await page.evaluate(
      (key) => chrome.storage.local.remove(["saviAccount", key]),
      key,
    );
  }
}
