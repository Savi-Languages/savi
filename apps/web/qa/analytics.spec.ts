import { test, expect, type Page } from "@playwright/test";

// Hard constraint #2: PostHog gets codes and numbers ONLY. Our explicit events
// go through trackAnalyticsEvent, but posthog-js AUTOCAPTURES clicks on its
// own, and by default it records the clicked element's text ($el_text,
// $elements_chain). A study word in the player is a <button>, so with the
// defaults one tap would send the word, and its furigana, to a third party.
// This drives the real SDK through the real PlayerView to pin that shut.

// Match the study fixture without importing React.
const STUDY_TEXT = [
  "秩序",
  "ちつじょ",
  "弁護士",
  "信用",
  "Antihero",
  "S01E02",
  "sample-ep2",
];

/** Every event the page tried to send to PostHog, as decoded JSON text. */
async function collectPostHog(
  page: Page,
): Promise<{ sent: string[]; unexpected: string[] }> {
  const port = Number(process.env.SAVI_QA_PORT ?? 5194);
  const origin = "http://127.0.0.1:" + port;
  const sent: string[] = [];
  const unexpected: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== origin) {
      unexpected.push(url.origin);
    } else if (url.pathname.startsWith("/qa-posthog/")) {
      sent.push(decodeURIComponent(url.href));
      const body = request.postData();
      if (body) sent.push(decode(body));
    }
  });
  // Fail closed: nothing may reach a real host.
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  // The <audio> element loads directly, outside the stubbed API client; an
  // unplayable source swaps the transcript for an error screen.
  await page.route("**/v2/episodes/sample-ep2/audio**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "audio/wav",
      body: silentWav(5),
    }),
  );
  await page.route("**/qa-posthog/**", (route) => {
    if (new URL(route.request().url()).pathname.endsWith(".js"))
      return route.fulfill({
        status: 200,
        contentType: "text/javascript",
        body: "",
      });
    // Answer remote config / flags as a default project does: autocapture on.
    // (The protected config never asks, as it sets advanced_disable_flags.)
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ autocapture_opt_out: false, featureFlags: {} }),
    });
  });
  return { sent, unexpected };
}

/** `seconds` of 8 kHz mono 8-bit silence. */
function silentWav(seconds: number): Buffer {
  const rate = 8000,
    n = rate * seconds,
    b = Buffer.alloc(44 + n, 0x80);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate, 28);
  b.writeUInt16LE(1, 32);
  b.writeUInt16LE(8, 34);
  b.write("data", 36);
  b.writeUInt32LE(n, 40);
  return b;
}

/** posthog-js sends uncompressed events as JSON, or as `data=<urlencoded>`. */
function decode(body: string): string {
  const form = new URLSearchParams(body).get("data");
  const text =
    body.trimStart().startsWith("{") || body.trimStart().startsWith("[")
      ? body
      : (form ?? body);
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return text;
  }
}

type Event = { event?: string; properties?: Record<string, unknown> };
/** Decode a batch object, bare array or single event. */
function eventsOf(text: string): Event[] {
  try {
    const json = JSON.parse(text);
    return Array.isArray(json)
      ? json
      : Array.isArray(json?.batch)
        ? json.batch
        : [json];
  } catch {
    return [];
  }
}

/** Tap a study word in the real player and return everything sent to
 *  PostHog, plus the properties of the tap's own $autocapture event. */
async function tapStudyWord(
  page: Page,
  privacy: "on" | "off",
): Promise<{ raw: string; click: Record<string, unknown> }> {
  const { sent, unexpected } = await collectPostHog(page);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(
    `/qa/analytics.html${privacy === "off" ? "?privacy=off" : ""}`,
  );
  const word = page.locator("button.tok", { hasText: "秩序" });
  await expect(word).toBeVisible();
  await word.click();
  // The tap opened the definition, so the click handler ran...
  await expect(page.getByText("discipline")).toBeVisible();
  // ...and posthog-js turned the click into an $autocapture event.
  const click = () =>
    sent.flatMap(eventsOf).find((e) => e.event === "$autocapture")?.properties;
  await expect.poll(() => click() !== undefined).toBe(true);
  // Bound observation to at least 500 ms after the click event.
  await page.waitForTimeout(500);
  await page.waitForLoadState("networkidle");
  expect(unexpected).toEqual([]);
  expect(errors).toEqual([]);
  return { raw: sent.join("\n"), click: click()! };
}

test.describe("analytics never carries study content", () => {
  // One browser engine is enough: this is about the SDK's payload, not layout.
  test.skip(
    ({ browserName, isMobile }) => browserName !== "chromium" || !!isMobile,
    "payload check runs once, on desktop Chromium",
  );

  test("detect delayed markers and block other origins", async ({ page }) => {
    const { sent, unexpected } = await collectPostHog(page);
    await page.route("**/collector-fixture", (route) =>
      route.fulfill({ contentType: "text/html", body: "<html></html>" }),
    );
    await page.goto("/collector-fixture");
    await page.evaluate(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      await fetch("/qa-posthog/e?title=" + encodeURIComponent("秩序"), {
        method: "POST",
        body: JSON.stringify({ title: "Antihero" }),
      });
      await fetch("https://example.invalid/blocked").catch(() => {});
    });
    expect(sent.join(" ")).toContain("秩序");
    expect(sent.join(" ")).toContain("Antihero");
    expect(unexpected).toEqual(["https://example.invalid"]);
  });

  test("blank production key disables all analytics", async ({ page }) => {
    const { sent, unexpected } = await collectPostHog(page);
    const messages: string[] = [];
    page.on("console", (message) => messages.push(message.text()));
    await page.goto("/qa/analytics.html?privacy=disabled");
    await page.locator("button.tok", { hasText: "秩序" }).click();
    await expect(page.getByText("discipline")).toBeVisible();
    await page.waitForLoadState("networkidle");
    expect(messages.join(" ")).toContain("off (no VITE_POSTHOG_KEY");
    expect(sent).toEqual([]);
    expect(unexpected).toEqual([]);
  });

  test("identifies, forwards codes and clears the synthetic session", async ({
    page,
  }) => {
    const { sent, unexpected } = await collectPostHog(page);
    await page.goto("/qa/analytics.html?episode=sample-ep2");
    const events = () => sent.flatMap(eventsOf);
    await expect
      .poll(() => events().map((e) => e.event))
      .toContain("qa_started");
    expect(
      events().find((e) => e.event === "qa_started")?.properties,
    ).toMatchObject({ distinct_id: "qa-account", count: 1 });
    await page.evaluate(() => {
      window.dispatchEvent(new Event("qa-sign-out"));
    });
    await expect(page.locator("body")).toHaveAttribute(
      "data-identity-reset",
      "true",
    );
    await page.waitForLoadState("networkidle");
    expect(events().map((e) => e.event)).not.toContain("qa_after_sign_out");
    expect(sent.join(" ")).not.toContain("sample-ep2");
    expect(unexpected).toEqual([]);
  });

  test("SDK defaults expose the tapped word and attributes", async ({
    page,
  }) => {
    // If this ever stops leaking, the protected test below proves nothing:
    // the harness has stopped exercising autocapture.
    const { click } = await tapStudyWord(page, "off");
    expect(JSON.stringify(click)).toContain("秩序");
    expect(click.$elements_chain).toContain("attr__class");
  });

  test("send clicks without words, attributes or episode", async ({ page }) => {
    const { raw, click } = await tapStudyWord(page, "on");
    // Nothing anywhere in any request: not the word, its reading, the line,
    // the show, the episode title or the episode id.
    for (const text of STUDY_TEXT) expect(raw, text).not.toContain(text);
    expect(click.$el_text).toBeUndefined();
    // The element path stays (clicks are useful as counts), but with no
    // attribute values and no class selectors; a study word's classes carry
    // its learning status (`w-new`, `target`).
    const chain = String(click.$elements_chain);
    expect(chain).not.toContain("attr__");
    expect(chain).not.toMatch(/\btok\b|w-new/);
    expect(chain).toMatch(/(^|;)button:/);
    // Session recording is off in code, whatever the project says remotely.
    expect(raw).not.toContain("$snapshot");
  });
});
