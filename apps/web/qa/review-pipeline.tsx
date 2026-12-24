// Development-only UI for the loopback synthetic Rust review_pipeline_qa
// example.
import { createRoot } from "react-dom/client";
import { api, daemonApi } from "../../../packages/ui/src/lib/instances";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
import WatchingReview from "../../../packages/ui/src/views/WatchingReview";
import "../src/index.css";
const backend = location.origin;
const token = "dev:review-qa";
const episode = {
  id: "qa-episode",
  title: "Synthetic episode",
  show: "Vocabulary QA",
  lang: "ja",
  source: "daemon" as const,
  lineCount: 3,
  durationMs: 30000,
  takeCount: 1,
};
const sidecar = {
  lang: "ja",
  lines: ["食べました。", "食べ物です。", "図書館です。"].map(
    (text, index) => ({
      index,
      text,
      startMs: 1000 + index * 3000,
      endMs: 3000 + index * 3000,
      sourceStartMs: 1000 + index * 3000,
    }),
  ),
};
const reply = (data: unknown) =>
  new Response(JSON.stringify(data), {
    headers: { "content-type": "application/json" },
  });
const transport: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { origin, pathname: path } = new URL(request.url);
  if (origin !== backend) throw Error("Unexpected QA origin");
  if (
    path.startsWith("/v2/watch-review") ||
    path.startsWith("/v2/settings") ||
    path === "/v2/tokenize" ||
    path.startsWith("/v2/dict/")
  ) {
    // Study calls can come from the daemon client. Keep its saved token local.
    request.headers.set("authorization", `Bearer ${token}`);
    return fetch(request);
  }
  if (path === "/v2/episodes") return reply({ episodes: [episode] });
  if (path === "/v2/episodes/qa-episode") return reply(sidecar);
  if (path === "/v2/review/card")
    return reply({
      html: "<p>Synthetic word details</p>",
      media: {},
      enriched: true,
    });
  throw Error("Unexpected isolated request: " + path);
};
api.setBaseUrl(backend);
api.setToken(token);
api.setFetchFn(transport);
daemonApi.setBaseUrl(backend);
daemonApi.setFetchFn(transport);
setAppLang("ja");
configureHostAudio({
  audio: async () => ({
    url: new URL("../../mobile/public/qa-audio.m4a", import.meta.url).href,
  }),
  sidecar: async () => sidecar as never,
});
createRoot(document.getElementById("root")!).render(
  <main className="app">
    <p className="p-3 text-sm">
      Isolated Review QA · synthetic vocabulary and audio
    </p>
    <WatchingReview onBack={() => location.reload()} />
  </main>,
);
