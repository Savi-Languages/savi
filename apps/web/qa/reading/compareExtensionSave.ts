import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, type Page } from "@playwright/test";

// Bundle only the actual study panel in the test process. Neither the web
// product nor the learner's browser loads extension or other tab data.
function panelScript() {
  const extension = new URL("../../../extension/", import.meta.url);
  const extensionRequire = createRequire(new URL("package.json", extension));
  const { buildSync } = extensionRequire("esbuild");
  const src = fileURLToPath(new URL("src/", extension));
  return buildSync({
    entryPoints: [src + "savi/watch-review/video-study.ts"],
    alias: { "@": src },
    platform: "browser",
    format: "iife",
    globalName: "extensionStudy",
    bundle: true,
    write: false,
  }).outputFiles[0].text;
}

// Timing includes Playwright actionability and UI confirmation. The
// extension callback acknowledges a selection without network or storage.
export async function compareExtensionSave(
  page: Page,
  webm: string,
  cues: { start: number; end: number; text: string }[],
) {
  const peer = await page.context().newPage();
  const fixture = new URL("/qa/synthetic-study", page.url()).href;
  const unexpected: string[] = [];
  try {
    await peer.route(/^https?:/, (route) => {
      if (route.request().url() === fixture) {
        return route.fulfill({
          contentType: "text/html",
          body:
            '<link rel="icon" href="data:,"><input type="file">' +
            "<video muted playsinline></video>",
        });
      }
      unexpected.push(new URL(route.request().url()).origin);
      return route.abort();
    });
    await peer.goto(fixture);
    await peer.addScriptTag({ content: panelScript() });
    await peer.locator("input").setInputFiles(webm);
    const player = peer.locator("video");
    await player.evaluate((video: HTMLVideoElement) => {
      const source = document.querySelector("input")!.files![0];
      video.src = URL.createObjectURL(source);
      video.muted = true;
    });
    await expect
      .poll(
        () =>
          player.evaluate((video: HTMLVideoElement) => {
            if (video.error) throw Error("Synthetic playback failed");
            return !!(
              video.videoWidth &&
              Number.isFinite(video.duration) &&
              video.duration >= 5 &&
              video.seekable.length &&
              video.seekable.end(0) >= 3
            );
          }),
        { timeout: 12000 },
      )
      .toBe(true);
    // WebKit can leave a hidden blob-backed <track> waiting for load.
    // Keep real cue activation and seeking without a second file load.
    await player.evaluate((video: HTMLVideoElement, captions) => {
      const track = video.addTextTrack("subtitles", "Japanese", "ja");
      track.mode = "hidden";
      for (const { start, end, text } of captions)
        track.addCue(new VTTCue(start, end, text));
      video.currentTime = 3;
      void video.play().catch((error) => {
        video.dataset.playError = String(error);
      });
    }, cues);
    await expect
      .poll(() =>
        player.evaluate((video: HTMLVideoElement) => {
          if (video.dataset.playError) throw Error(video.dataset.playError);
          const cue = video.textTracks[0].activeCues?.[0];
          if (
            !cue ||
            cue.startTime !== 3 ||
            video.paused ||
            video.seeking ||
            video.currentTime <= 3 ||
            video.currentTime >= 5
          )
            return false;
          video.pause();
          return true;
        }),
      )
      .toBe(true);
    await player.evaluate((video: HTMLVideoElement) => {
      const line = video.textTracks[0].activeCues![0] as VTTCue;
      const cue = {
        lang: "ja",
        episodeId: "synthetic",
        episodeTitle: "Rain at the station",
        show: "Rain",
        lineStartMs: line.startTime * 1000,
        lineEndMs: line.endTime * 1000,
        lineText: line.text,
      };
      const panel = (
        window as typeof window & {
          extensionStudy: {
            studyControls(study: object): HTMLElement;
          };
        }
      ).extensionStudy.studyControls({
        cue,
        async apply(focus: string, _: string, phrase: boolean, action: string) {
          const row = [focus, phrase, action, cue.lineStartMs, cue.lineEndMs];
          const trace = document.createElement("output");
          trace.dataset.saved = JSON.stringify(row);
          document.body.append(trace);
          return "saved";
        },
      });
      document.body.append(panel);
    });
    const line = peer.getByLabel("Select a word or phrase");
    await expect(line).toHaveValue("雨が止んだ。");
    const save = peer.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await line.selectText();
    await expect(save).toBeEnabled();
    const start = performance.now();
    await save.click();
    await expect(
      peer.getByText("Saved to Soak.", { exact: true }),
    ).toBeVisible();
    const elapsed = Math.round(performance.now() - start);
    await expect(save).toBeDisabled();
    await expect(peer.locator("[data-saved]")).toHaveCount(1);
    await expect(peer.locator("[data-saved]")).toHaveAttribute(
      "data-saved",
      JSON.stringify(["雨が止んだ。", true, "save_bookmark", 3000, 5000]),
    );
    expect(unexpected).toEqual([]);
    return elapsed;
  } finally {
    await peer.close();
  }
}
