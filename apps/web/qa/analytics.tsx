// Development-only entry for analytics.spec.ts: the REAL PlayerView, with
// annotated (tappable) study words, under the REAL posthog-js SDK initialised
// with the same POSTHOG_PRIVACY_CONFIG both hosts spread into posthog.init.
//
// PostHog traffic goes to a same-origin path the spec intercepts and fulfils
// locally, so nothing leaves the machine. `?privacy=off` drops the privacy
// config. That is the spec's control run: it proves the harness really does
// capture a click's text when unprotected, so the protected run can't pass
// vacuously.
import { createRoot } from "react-dom/client";
import posthog from "posthog-js";
import "../src/index.css";
import PlayerView from "../../../packages/ui/src/views/PlayerView";
import { startWebAnalytics } from "../src/posthog";
import { trackAnalyticsEvent } from "../../../packages/ui/src/lib/analytics";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import { api, daemonApi } from "../../../packages/ui/src/lib/instances";

/** Study content the spec asserts never reaches an analytics payload. */
export const STUDY = {
  show: "Antihero",
  title: "S01E02 Episode 2",
  surface: "秩序",
  reading: "ちつじょ",
  line: "弁護士の信用と秩序を",
} as const;

const mode = new URLSearchParams(location.search).get("privacy");
const host = location.origin + "/qa-posthog";
const key = "phc_qa_analytics_privacy";
const transport = {
  disable_compression: true,
  request_batching: false,
  opt_out_useragent_filter: true,
};
if (mode === "off") {
  // Positive control only. Never use the production key or destination.
  posthog.init(key, {
    ...transport,
    api_host: host,
    capture_exceptions: false,
  });
} else {
  const analytics = startWebAnalytics(
    {
      PROD: true,
      VITE_POSTHOG_KEY: mode === "disabled" ? "  " : key,
      VITE_POSTHOG_HOST: host,
    },
    transport,
  );
  analytics?.identify("qa-account");
  const unsubscribe = analytics?.subscribe();
  trackAnalyticsEvent({ event: "qa_started", properties: { count: 1 } });
  window.addEventListener("qa-sign-out", () => {
    unsubscribe?.();
    analytics?.reset();
    trackAnalyticsEvent({ event: "qa_after_sign_out" });
    document.body.dataset.identityReset = String(
      !analytics || posthog.get_distinct_id() !== "qa-account",
    );
  });
}
const respond = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
const tokens = ["弁護士", "の", "信用", "と", "秩序", "を"].map((text) => ({
  text,
  ...(text === "の" || text === "と" || text === "を"
    ? {}
    : { lemma: text, bucket: "learning" as const }),
  ...(text === STUDY.surface ? { reading: STUDY.reading } : {}),
}));
const sampleFetch: typeof fetch = async (input) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === "/v2/episodes/sample-ep2")
    return respond({
      title: STUDY.title,
      source: "sample",
      lang: "ja",
      show: STUDY.show,
      spans: [],
      lines: [
        {
          index: 0,
          startMs: 0,
          endMs: 5000,
          sourceStartMs: 0,
          text: STUDY.line,
        },
      ],
    });
  if (path === "/v2/episodes/sample-ep2/synthesis")
    return respond({ new: [], wordBox: [] });
  if (path === "/v2/episodes/sample-ep2/annotated")
    return respond({ lang: "ja", lines: [{ index: 0, tokens }] });
  if (path.startsWith("/v2/dict/"))
    return respond({
      lang: "ja",
      term: STUDY.surface,
      entries: [
        {
          kanji: [STUDY.surface],
          readings: [STUDY.reading],
          senses: [{ glosses: ["order", "discipline"], pos: ["noun"] }],
        },
      ],
    });
  // Everything else the player asks for is optional chrome; absent is fine.
  return new Response("{}", {
    status: 404,
    headers: { "content-type": "application/json" },
  });
};
api.setBaseUrl(location.origin);
daemonApi.setBaseUrl(location.origin);
api.setToken("dev:analytics-qa");
api.setFetchFn(sampleFetch);
daemonApi.setFetchFn(sampleFetch);

const episode: LibraryEpisode = {
  id: "sample-ep2",
  title: STUDY.title,
  lang: "ja",
  lineCount: 1,
  durationMs: 5000,
  takeCount: 1,
  show: STUDY.show,
  createdAtMs: 1,
  source: "daemon",
};
createRoot(document.getElementById("root")!).render(
  <PlayerView
    episode={episode}
    onBack={() => {}}
    onSynthesis={() => {}}
    onTakes={() => {}}
  />,
);
