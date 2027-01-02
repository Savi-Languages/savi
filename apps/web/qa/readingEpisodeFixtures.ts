import { installFixtureVoice } from "./syntheticVoice";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
export function createReadingEpisodeFixtures() {
  const fixtureOptions = new URLSearchParams(location.search);
  if (fixtureOptions.has("vocabulary")) installFixtureVoice();
  if (fixtureOptions.has("httpAudio")) {
    // Let Vite resolve the same clip in development and release QA builds.
    // The speech clip ends before the second passage starts at four seconds.
    const audioUrl =
      fixtureOptions.get("httpAudio") === "long"
        ? new URL("../../mobile/public/qa-audio.m4a", import.meta.url).href
        : new URL("../../mobile/public/qa-speech-ja.m4a", import.meta.url).href;
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) =>
      blob instanceof Blob && blob.type.startsWith("audio/")
        ? audioUrl
        : original(blob);
  }
  const wordDialog = fixtureOptions.get("wordDialog");
  if (fixtureOptions.has("transcriptionPreview")) {
    configureReadingTranscription({
      models: [{ id: "fixture", label: "Fixture only" }],
      description: "Isolated fixture",
      transcribe: async () => {
        if (fixtureOptions.has("holdTranscript")) {
          await new Promise<void>((resolve) =>
            window.addEventListener(
              "qa:finish-transcription",
              () => resolve(),
              {
                once: true,
              },
            ),
          );
        }
        return {
          id: crypto.randomUUID(),
          lang: "ja",
          title: "Transcript",
          author: "",
          sentences: [{ text: "雨です。", startMs: 0, endMs: 1000 }],
        };
      },
    });
  }
  if (fixtureOptions.get("failFileExport") === "once") {
    configureFileExport(async () => {
      configureFileExport(null);
      throw new Error("Could not open the save sheet. Try exporting again.");
    });
  }
  if (fixtureOptions.has("ankiFilePreview")) {
    configureAnkiFileExport(async (payload) => {
      window.dispatchEvent(
        new CustomEvent("savi.qa.anki-file", { detail: payload }),
      );
    });
  }
  const showFixture = fixtureOptions.has("shows");
  const showLanguage = fixtureOptions.get("showLanguage") ?? "ja";
  let rejectScenePool = fixtureOptions.has("rejectScenePool");
  const practiceFixture = fixtureOptions.has("practice");
  const showEpisodes = [1, 2, 10].map((n) => ({
    id: `QA Show/S01E${String(n).padStart(2, "0")}`,
    title: practiceFixture
      ? n === 1
        ? "海辺の喫茶店"
        : n === 2
          ? "朝の市場"
          : "星空の下で"
      : `S01E${String(n).padStart(2, "0")} · A walk after rain`,
    show: practiceFixture ? "町の声" : "QA Show",
    showId: "qa-show",
    captureId: `qa-capture-${n}`,
    lang: showLanguage,
    lineCount: 2,
    durationMs: 12000,
    takeCount: 1,
  }));
  if (fixtureOptions.has("coastShelf")) {
    const names = ["海辺の手紙", "町の声", "市場の日本語"];
    const titles = [
      "夕暮れの灯台",
      "北へ向かう列車",
      "星空の下で",
      "朝の市場",
      "町の音",
      "朝の挨拶",
      "新鮮な果物",
      "みかん",
    ];
    const base = showEpisodes[0];
    showEpisodes.splice(
      0,
      showEpisodes.length,
      ...titles.map((part, i) => {
        const show = names[Math.floor(i / 3)];
        const title = "S1E" + ((i % 3) + 1) + " · " + part;
        return {
          ...base,
          id: show + "/" + title,
          title,
          show,
          showId: show,
          captureId: "qa-coast-" + i,
          createdAtMs: 200 - i,
          durationMs: i ? 9000 : 42000,
        };
      }),
    );
  }
  if (fixtureOptions.has("coastGallery")) {
    // Separate seasons, title-less captures and an extra long title.
    const base = showEpisodes[0];
    for (const [show, title] of [
      ["海辺の手紙", "海辺の手紙 S02E01 - 風の便り"],
      ["海辺の手紙", "S02E04"],
      ["小さな旅", "S01E02"],
      ["新幹線の車窓から日本の四季を楽しむ旅", "S01E01"],
      ["夜のラジオ", "真夜中の散歩"],
    ]) {
      showEpisodes.push({
        ...base,
        id: show + "/" + title,
        show,
        showId: show,
        captureId: "qa-gallery-" + showEpisodes.length,
        title,
      });
    }
  }
  if (fixtureOptions.has("looseRecording")) {
    showEpisodes.push({
      ...showEpisodes[0],
      id: "starlight",
      show: "",
      showId: "",
      title: "星空の下で",
      captureId: "star-2",
      durationMs: 8000,
    });
  }
  const soundCues = fixtureOptions.has("soundCues");
  const cueText = (n: number) =>
    practiceFixture
      ? n === 0
        ? "「今日は何にしますか。」"
        : "「紅茶をお願いします。」"
      : soundCues && n === 2
        ? "（エンジン音）"
        : `第${n + 1}節。雨が止んだ。猫が静かな道を歩いている。`;
  const showSidecar = {
    title: fixtureOptions.has("legacyPosition") ? "夕暮れの灯台" : "QA episode",
    source: "fixture",
    lang: "ja",
    spans: [],
    lines: [
      {
        index: 0,
        text: cueText(0),
        sourceStartMs: 10000,
        startMs: 0,
        endMs: 3000,
      },
      {
        index: 2,
        text: cueText(2),
        sourceStartMs: 18000,
        startMs: 4000,
        endMs: 7000,
      },
      ...(soundCues
        ? [
            {
              index: 3,
              text: cueText(3),
              sourceStartMs: 22000,
              startMs: 9000,
              endMs: 11000,
            },
          ]
        : []),
    ],
  };
  const showSubtitles =
    "WEBVTT\n\n" +
    Array.from({ length: 60 }, (_, i) => {
      const time = (t: number) =>
        `00:${String(Math.floor(t / 60)).padStart(2, "0")}:` +
        `${String(t % 60).padStart(2, "0")}.000`;
      return `${time(10 + i * 4)} --> ${time(13 + i * 4)}\n${cueText(i)}`;
    }).join("\n\n");
  return {
    fixtureOptions,
    wordDialog,
    showFixture,
    showEpisodes,
    showSidecar,
    showLanguage,
    showSubtitles,
    practiceFixture,
    rejectScenePool,
  };
}
