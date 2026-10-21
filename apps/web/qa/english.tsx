import { createRoot } from "react-dom/client";
import "../src/index.css";
import EpisodeEnglishView from "../../../packages/ui/src/views/EpisodeEnglishView";
import SaviApp from "../../../packages/ui/src/App";
import { navigate } from "../../../packages/ui/src/lib/navigation";
import { setNowPlaying } from "../../../packages/ui/src/lib/nowPlaying";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import { api, daemonApi } from "../../../packages/ui/src/lib/instances";
const generated = new URLSearchParams(location.search).has("generated");
const withPlayer = new URLSearchParams(location.search).has("player");
const calls: any[] = [];
Object.assign(window, { englishQaCalls: calls });
const cues = Array.from({ length: 45 }, (_, i) => ({
  startMs: 1000 + i * 2000,
  endMs: 2500 + i * 2000,
  text: `これは第${i + 1}文です。`,
}));
const english = cues.map((c, i) => ({
  ...c,
  text: `Sentence ${i + 1}. We followed the quiet road home, listening to the rain in the trees.`,
}));
const sidecar = {
  lang: "ja",
  show: "A story in the rain",
  title: "The way home",
  lines: cues.map((c, i) => ({ ...c, index: i, sourceStartMs: c.startMs })),
  spans: [],
  ...(!generated
    ? {
        englishSubtitles: {
          version: 1,
          language: "en",
          provider: "netflix",
          sourceId: "netflix:123",
          trackId: "en",
          sourceCues: cues,
          cues: english,
        },
      }
    : {}),
};
const respond = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
const fake: typeof fetch = async (input, init) => {
  const path = new URL(String(input), location.origin).pathname;
  calls.push({ path, body: init?.body });
  if (path === "/v2/episodes/Test%2FEpisode") return respond(sidecar);
  if (path.endsWith("/subtitles")) return new Response("");
  if (path === "/v2/episodes") return respond({ episodes: [] });
  if (path === "/v2/settings") return respond({ settings: {} });
  if (path.endsWith("/annotated")) return respond({ lang: "ja", lines: [] });
  if (path === "/v2/ai/chat") return respond({ text: JSON.stringify({ translation: "The rain was getting stronger, so we decided to return home." }) });
  return respond(sidecar);
};
api.setBaseUrl(location.origin);
api.setToken("dev:english-qa");
api.setFetchFn(fake);
daemonApi.setBaseUrl(location.origin);
daemonApi.setFetchFn(fake);
const episode = {
  id: "Test/Episode",
  source: "daemon",
  captureId: "netflix_123",
  show: "A story in the rain",
  title: "The way home",
  lang: "ja",
  lineCount: cues.length,
  durationMs: 90000,
  takeCount: 1,
} as const;
if (withPlayer) {
  configureHostAudio({
    audio: async () => ({ url: new URL("../../mobile/public/qa-audio.m4a", import.meta.url).href }),
    sidecar: async () => ({ ...sidecar, title: episode.title, source: "sample" }),
  });
  setNowPlaying("english-qa", episode);
  navigate({ page: "relisten", episode, view: "english" });
}
createRoot(document.getElementById("root")!).render(
  withPlayer ? <SaviApp accountId="english-qa" /> : <div className="app">
    <EpisodeEnglishView episode={episode as any} onBack={() => {}} />
  </div>,
);
