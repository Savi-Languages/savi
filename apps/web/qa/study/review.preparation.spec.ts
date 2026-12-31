import {
  blockExternalRequests,
  activate,
  checkLayout,
} from "./review.testFixtures";
import { test, expect, type Page } from "@playwright/test";

test.beforeEach(blockExternalRequests);

test("Netflix history preview reports an incomplete date", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=import");
  await page
    .getByLabel("Netflix profile", { exact: true })
    .fill("Sample profile");
  await page.getByLabel("Viewing activity CSV").setInputFiles({
    name: "activity.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Title,Date\nMissing year,9/1/"),
  });
  await activate(page.getByRole("button", { name: "Preview import" }), info);
  await expect(page.getByRole("alert")).toContainText("Row 2: Invalid date");
});

test("Netflix history form and grouped episode estimates fit a phone", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=import");
  await page
    .getByLabel("Netflix profile", { exact: true })
    .fill("Sample profile");
  await checkLayout(page, info, "netflix-form");
  await activate(
    page.getByRole("button", { name: /Antihero.*2 viewing records/ }),
    info,
  );
  await page
    .getByRole("spinbutton", { name: "Runtime in minutes", exact: true })
    .first()
    .scrollIntoViewIfNeeded();
  await checkLayout(page, info, "netflix-expanded");
  await page
    .getByRole("spinbutton", { name: "Estimate per episode (minutes)" })
    .fill("54");
  await activate(
    page.getByRole("button", { name: "Apply estimate to 2 episodes" }),
    info,
  );
  await expect(page.getByText("Ready", { exact: true })).toHaveCount(2);
  await page.getByLabel("Needs review only", { exact: true }).check();
  await expect(page.getByText("No shows match this filter.")).toBeVisible();
});

test("target-word preparation and refresh fit a phone", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=targets");
  await expect(
    page.getByRole("button", { name: "Refresh words", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("いちじるしい", { exact: true })).toBeVisible();
  await expect(page.getByText(/^1 word ·/)).toBeVisible();
  await checkLayout(page, info, "target-words");
  await activate(
    page.getByRole("button", { name: "Refresh words", exact: true }),
    info,
  );
  await expect(page.getByText("いちじるしい", { exact: true })).toBeVisible();
});

test("AI generation and regeneration show a visible loading indicator", async ({
  page,
}, info) => {
  await page.clock.install();
  // The saved occurrence needs the original episode and the exact grouped
  // caption before the learner can open its card.
  await page.goto("/qa/?surface=savedDetails&ai=slow&discover&grouped");
  await activate(page.getByRole("button", { name: /^著しい/ }).first(), info);
  await activate(page.getByRole("button", { name: "Card details" }), info);
  const progress = page
    .getByRole("status")
    .filter({ hasText: "AI is generating" });
  const generate = page.getByRole("button", {
    name: "Generate explanation with AI",
    exact: true,
  });
  await expect(generate).toBeVisible();
  await generate.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "ai-ready-to-generate");
  await activate(generate, info);
  await expect(progress).toBeVisible();
  await progress.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "ai-generating");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(progress.locator("[aria-hidden=true]")).toHaveCSS(
    "animation-name",
    "none",
  );
  await page.clock.fastForward(15000);
  await expect(progress).toHaveCount(0);
  await expect(page.getByText(/Explanation generated/)).toBeVisible();
  const quickRegenerate = page.getByRole("button", {
    name: "Regenerate explanation with AI",
    exact: true,
  });
  await quickRegenerate.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "explanation-action-collapsed");
  await activate(quickRegenerate, info);
  await expect(
    page.getByRole("textbox", { name: "Teaching preferences", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "AI is regenerating" }),
  ).toBeVisible();
  await page.clock.fastForward(15000);
  await expect(page.getByText(/Explanation updated/)).toBeVisible();
  await activate(
    page.getByRole("button", { name: /AI prompt & teaching preferences/ }),
    info,
  );
  await page
    .getByRole("textbox", { name: "Teaching preferences", exact: true })
    .fill("Use concise English.");
  await activate(
    page.getByRole("button", { name: "Regenerate explanation", exact: true }),
    info,
  );
  const regeneration = page
    .getByRole("status")
    .filter({ hasText: "AI is regenerating" });
  await expect(regeneration).toBeVisible();
  await regeneration.scrollIntoViewIfNeeded();
  await checkLayout(page, info, "ai-regenerating");
  await page.clock.fastForward(15000);
  await expect(regeneration).toHaveCount(0);
  await expect(page.getByText(/Explanation updated/)).toBeVisible();
  await activate(
    page.getByText("Full AI prompt · read-only", { exact: true }),
    info,
  );
  await expect(
    page.getByRole("textbox", { name: "Full AI prompt", exact: true }),
  ).toHaveAttribute("readonly", "");
});

test("first-run audio terms and both decisions fit the screen", async ({
  page,
}, info) => {
  await page.goto("/qa/?surface=consent");
  await expect(
    page.getByRole("heading", { name: "Before you listen" }),
  ).toBeVisible();
  const allow = page.getByRole("button", {
    name: "Allow background listening",
  });
  await allow.scrollIntoViewIfNeeded();
  await expect(allow).toBeInViewport();
  const decline = page.getByRole("button", { name: "Decline and sign out" });
  await decline.scrollIntoViewIfNeeded();
  await expect(decline).toBeInViewport();
  await checkLayout(page, info, "capture-consent");
});

/** A microphone that always works and always records enough to send. */
async function fakeMicrophone(page: Page) {
  await page.addInitScript(() => {
    const stream = { getTracks: () => [{ stop() {} }] };
    Object.defineProperty(navigator, "mediaDevices", {
      value: { getUserMedia: async () => stream },
    });
    class FakeRecorder {
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      static isTypeSupported = () => true;
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([new Uint8Array(4096)]) });
        this.onstop?.();
      }
    }
    (window as unknown as { MediaRecorder: unknown }).MediaRecorder =
      FakeRecorder;
  });
}

test("the composer says it is transcribing until the words land", async ({
  page,
}, info) => {
  // The box looked exactly like idle while the transcript was on its way, so
  // the wait read as a failure.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fakeMicrophone(page);
  await page.goto("/qa/?surface=composer&holdTranscript");
  // One element held across the press: its accessible name changes from
  // "Hold to speak" to "Release to send" the moment it is pressed.
  const mic = await page
    .getByRole("button", { name: "Hold to speak" })
    .elementHandle();
  await mic!.dispatchEvent("mousedown");
  await mic!.dispatchEvent("mouseup");

  const box = page.getByRole("textbox");
  await expect(box).toHaveAttribute("aria-busy", "true");
  await expect(box).toHaveAttribute("readonly", "");
  await expect(
    page.getByRole("button", { name: "Transcribing" }),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
  await checkLayout(page, info, "composer-transcribing");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("qa:transcript-ready")),
  );

  await expect(box).toHaveValue("Quiero comprar un martillo");
  await expect(box).toBeEditable();
  await checkLayout(page, info, "composer-editable");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  await activate(page.getByRole("button", { name: "+ do" }), info);
  await expect(page.getByRole("textbox")).toHaveCount(2);
  await checkLayout(page, info, "composer-speech-and-action");
  expect(errors).toEqual([]);
});

test("a debrief that could not be written says so, with a retry", async ({
  page,
}, info) => {
  // An unusable reply was dropped as null: the waiting line vanished and the
  // screen just had less on it.
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/qa/?surface=debrief");
  await expect(page.getByText("You met")).toBeVisible();
  await expect(page.getByText(/could not be written/i).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await checkLayout(page, info, "debrief-failed");
  expect(errors).toEqual([]);
});
