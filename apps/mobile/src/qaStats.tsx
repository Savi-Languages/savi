// Isolated display fixtures; no production account or learning-history writes.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { api, daemonApi, drive } from "@savi/ui";
import { loadAudioSync } from "../../../packages/ui/src/lib/audioSyncSettings";
import { configureEpisodeDownloads } from "@ui/lib/episodeDownloads";
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
import { bumpLibrary } from "../../../packages/ui/src/lib/libraryRevision";
import EngagementStats from "../../../packages/ui/src/views/EngagementStats";
import "./style.css";
const response = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    }),
  );
let present = true,
  title = "Original QA Show";
api.setBaseUrl(location.origin);
api.setToken("dev:mobile-stats-qa");
daemonApi.setBaseUrl("");
configureEpisodeDownloads({
  download: async () => {
    throw Error("Display fixture only");
  },
  remove: async () => {},
  has: async () => false,
  list: async () => [],
});
api.setFetchFn(async (input) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === "/v2/settings")
    return response({
      settings: {
        audioSync: {
          value: { enabled: true, vaultPath: "QA", vaultFolderId: "qa" },
        },
      },
    });
  if (path === "/v2/drive/token")
    return response({
      accessToken: "qa-only",
      expiresAtMs: Date.now() + 3600000,
    });
  if (path === "/v2/stats/engagement")
    return response({
      bucketMs: 900000,
      buckets: [
        {
          bucketStartMs: Math.floor(Date.now() / 900000) * 900000,
          kind: "watch",
          engagedMs: 60000,
        },
      ],
      totals: {
        watchMs: 60000,
        flashcardMs: 0,
        relistenMs: 0,
        listenMs: 0,
        ambientMs: 0,
      },
      topSources: [
        { source: "watch:netflix:123456", kind: "watch", engagedMs: 30000 },
        {
          source: "relisten:original-show/S01E02",
          kind: "relisten",
          engagedMs: 30000,
        },
      ],
    });
  throw Error("Unexpected Stats QA request " + path);
});
drive.setFetchFn(async () =>
  response({
    files: present
      ? ["audio", "sidecar"].map((kind) => ({
          id: "qa-stats-" + kind,
          md5Checksum: "a".repeat(32),
          appProperties: {
            saviCaptureId: "qa-stats-original",
            saviEpisodeId: "original-show/S01E02",
            saviTitle: title + " S01E02",
            saviShow: title,
            saviShowId: "netflix:123456",
            saviLang: "ja",
            saviDurationMs: "60000",
            saviLineCount: "2",
            saviType: kind,
          },
        }))
      : [],
  }),
);
setAppLang("ja");
await loadAudioSync(api);
function App() {
  const [revision, setRevision] = useState(0);
  function update(next: boolean, name = title) {
    present = next;
    title = name;
    bumpLibrary();
    window.dispatchEvent(new Event("focus"));
    setRevision((n) => n + 1);
  }
  return (
    <main
      className="p-4 space-y-4"
      style={{
        paddingTop: "calc(env(safe-area-inset-top) + 16px)",
        paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)",
      }}
    >
      <h1>Stats display QA</h1>
      <p>Original fixture only. Desktop daemon disabled.</p>
      <button onClick={() => update(true, "Updated QA Show")}>
        Rename fixture show
      </button>
      <button onClick={() => update(false)}>Remove fixture library</button>
      <button onClick={() => update(true, "Original QA Show")}>
        Restore fixture library
      </button>
      <span className="sr-only">Fixture revision {revision}</span>
      <EngagementStats />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
