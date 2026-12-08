import { expect, test } from "@playwright/test";

interface Heard {
  text: string;
  source: string;
}
interface VoiceProbe {
  heard: Heard[];
  utterances: SpeechSynthesisUtterance[];
}

test("credits only the example that actually started speaking", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const probe: VoiceProbe = { heard: [], utterances: [] };
    Object.assign(window, { voiceProbe: probe });
    window.addEventListener("qa:heard-cue", (event) => {
      const { text, source } = (event as CustomEvent<Heard>).detail;
      probe.heard.push({ text, source });
    });
    const voice = { lang: "ja", name: "Test", localService: true };
    const synth = Object.assign(new EventTarget(), {
      getVoices: () => [voice],
      cancel: () => {},
      speak: (u: SpeechSynthesisUtterance) => probe.utterances.push(u),
    });
    class Utterance {
      constructor(readonly text: string) {}
    }
    for (const [name, value] of Object.entries({
      MediaSource: undefined,
      ManagedMediaSource: undefined,
      speechSynthesis: synth,
      SpeechSynthesisUtterance: Utterance,
    }))
      Object.defineProperty(window, name, { configurable: true, value });
  });
  await page.goto("/qa/?surface=menu&largeShelf&flashcardLibrary");
  await page.getByRole("button", { name: /^Flashcards/ }).click();
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("button", { name: "Play this line (o)" }).click();
  await page.evaluate(() => {
    const { utterances } = (window as Window & { voiceProbe: VoiceProbe })
      .voiceProbe;
    if (utterances.length !== 2) throw Error("Expected word and line audio");
    // Engines may deliver a stale start after cancel, or a duplicate start.
    for (const u of [utterances[0], utterances[1], utterances[1]]) {
      u.onstart?.call(u, new Event("start") as SpeechSynthesisEvent);
    }
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as Window & { voiceProbe: VoiceProbe }).voiceProbe.heard,
      ),
    )
    .toEqual([{ text: "Recording 1 example.", source: "review:tts" }]);
});
