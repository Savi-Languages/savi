// Included only in the separately identified QA app. All broker responses and
// transfer bytes are original fixtures; native storage/hash/playback are real.
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { Filesystem } from "@capacitor/filesystem";
import { api, daemonApi, drive } from "@savi/ui";
import { configureEpisodeDownloads } from "@ui/lib/episodeDownloads";
import { configureHostAudio } from "@ui/lib/audioSource";
import { configurePlaybackElement } from "@ui/lib/playbackElement";
import { readingAccountScope } from "@ui/lib/readingRepository";
import OfflineMix from "@ui/views/OfflineMix";
import { episodeByDriveFile, immersionLibrary } from "@ui/lib/immersion";
import {
  driveLibraryEpisode,
  type DriveEpisode,
  type LibraryEpisode,
  configureLibraryCache,
} from "../../../packages/ui/src/lib/driveLibrary";
import { loadAudioSync } from "../../../packages/ui/src/lib/audioSyncSettings";
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
import { useShowLibrary } from "../../../packages/ui/src/lib/showLibrary";
import { bumpLibrary, useLibraryRevision } from "@ui/lib/libraryRevision";
import DriveSyncSection from "../../../packages/ui/src/views/DriveSyncSection";
import EpisodeList from "../../../packages/ui/src/views/EpisodeList";
import {
  createMobileDownloads,
  mobileAudio,
  mobileSidecar,
  libraryCache,
} from "./mediaCache";
import { nativeAudio } from "./nativeAudio";
import "./style.css";
const ep: DriveEpisode = {
  captureId: "qa-download-original",
  episodeId: "qa-download-original",
  title: "Original downloaded recording",
  lang: "en",
  lineCount: 2,
  durationMs: 30000,
  show: null,
  showId: null,
  audioFileId: "qa-download-audio",
  sidecarFileId: "qa-download-sidecar",
  audioRevision: "4d0b063978467c79dde6d19f61e5f07d",
  sidecarRevision: "f3e5beca5647afb1485588dca6f09371",
  subtitlesFileId: null,
  recapFileId: "qa-download-recap",
  recapRevision: "4d0b063978467c79dde6d19f61e5f07d",
};
let connected = localStorage.getItem("qa.drive.connected") !== "false";
let enabled = localStorage.getItem("qa.drive.enabled") !== "false";
let fail = false,
  inventoryFail = false,
  trashFail = false,
  transfers = 0,
  disconnects = 0;
const deletedFiles = new Set<string>(
  JSON.parse(localStorage.getItem("qa.drive.deleted") ?? "[]"),
);
const response = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
api.setBaseUrl(location.origin);
api.setToken("dev:mobile-download-qa");
daemonApi.setBaseUrl("");
api.setFetchFn(async (input, init) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === "/v2/drive/status")
    return response({ connected, googleEmail: "fixture@example.test" });
  if (path === "/v2/drive/token")
    return connected
      ? response({ accessToken: "qa-only", expiresAtMs: Date.now() + 3600000 })
      : response({ error: "Fixture disconnected" }, 404);
  if (path === "/v2/drive" && init?.method === "DELETE") {
    connected = false;
    localStorage.setItem("qa.drive.connected", "false");
    disconnects++;
    return response({ ok: true });
  }
  if (path === "/v2/settings")
    return response({
      settings: {
        audioSync: { value: { enabled, vaultPath: "QA", vaultFolderId: "qa" } },
      },
    });
  if (path === "/v2/settings/audioSync" && init?.method === "PUT") {
    const body = JSON.parse(String(init.body));
    enabled = body.value.enabled;
    localStorage.setItem("qa.drive.enabled", String(enabled));
    return response(body);
  }
  throw Error("Unexpected QA request " + path);
});
drive.setFetchFn(async (input, init) => {
  if (inventoryFail) throw Error("Fixture inventory unavailable");
  if (!connected) return response({ error: "Fixture disconnected" }, 401);
  if (init?.method === "PATCH") {
    if (trashFail) return response({ error: "Fixture trash failed" }, 500);
    deletedFiles.add(
      decodeURIComponent(new URL(String(input)).pathname.split("/").pop()!),
    );
    localStorage.setItem("qa.drive.deleted", JSON.stringify([...deletedFiles]));
    return response({ ok: true });
  }
  return response({
    files: ["audio", "sidecar", "recap"]
      .map((kind) => ({
        id:
          kind === "audio"
            ? ep.audioFileId
            : kind === "recap"
              ? ep.recapFileId
              : ep.sidecarFileId,
        md5Checksum: kind === "sidecar" ? ep.sidecarRevision : ep.audioRevision,
        appProperties: {
          saviCaptureId: ep.captureId,
          saviEpisodeId: ep.episodeId,
          saviTitle: ep.title,
          saviLang: "en",
          saviDurationMs: "30000",
          saviLineCount: String(ep.lineCount),
          saviType: kind,
        },
      }))
      .filter((file) => !deletedFiles.has(file.id!)),
  });
});
const downloads = createMobileDownloads(async (id, path, check) => {
  if (!connected) throw Error("Fixture disconnected");
  if (fail && id === ep.sidecarFileId)
    throw Error("Fixture interrupted transcript download");
  transfers++;
  const blob = await (
    await fetch(
      id === ep.sidecarFileId ? "/qa-download-sidecar.json" : "/qa-audio.m4a",
    )
  ).blob();
  for (let start = 0; start < blob.size; start += 65536) {
    check();
    const bytes = new Uint8Array(
      await blob.slice(start, start + 65536).arrayBuffer(),
    );
    const data = btoa(
      Array.from(bytes, (b) => String.fromCharCode(b)).join(""),
    );
    if (start === 0) await Filesystem.writeFile({ path, data });
    else await Filesystem.appendFile({ path, data });
  }
});
configureEpisodeDownloads(downloads);
configureHostAudio({ audio: mobileAudio, sidecar: mobileSidecar });
configurePlaybackElement(nativeAudio);
configureLibraryCache(libraryCache);
setAppLang("en");
await loadAudioSync(api);
function LibraryStatus() {
  const { shows, loading } = useShowLibrary();
  return (
    <p>
      {loading
        ? "Library loading"
        : `Library: ${shows.length} recording${shows.length === 1 ? "" : "s"}`}
    </p>
  );
}
function TransferStatus() {
  // Disconnect finishes in the Drive panel, outside the fixture's run().
  useLibraryRevision();
  return (
    <p>
      {`Fixture transfers: ${transfers}; disconnects: ${disconnects}; `}
      connected: {String(connected)}
    </p>
  );
}
function App() {
  const [mix, setMix] = useState<LibraryEpisode[]>();
  const [status, setStatus] = useState("Ready"),
    [player, setPlayer] = useState<HTMLAudioElement | null>(null),
    [position, setPosition] = useState(""),
    [tick, setTick] = useState(0);
  useEffect(
    () => () => {
      player?.pause();
      player?.removeAttribute("src");
      player?.load();
    },
    [player],
  );
  async function run(fn: () => Promise<string>) {
    setStatus("Working");
    try {
      setStatus(await fn());
      setTick((t) => t + 1);
      bumpLibrary();
    } catch (e) {
      setStatus("Error: " + String(e));
    }
  }
  async function prepare(interrupt = false) {
    player?.pause();
    // A QA upgrade can change the bundled transcript. Remove the revision
    // actually saved on this device, keeping the normal stale-write check.
    const previous = (await downloads.list()).find(
      (item) =>
        item.captureId === ep.captureId &&
        item.audioFileId === ep.audioFileId &&
        item.sidecarFileId === ep.sidecarFileId,
    );
    if (previous) await downloads.remove(driveLibraryEpisode(previous));
    connected = true;
    enabled = true;
    fail = interrupt;
    inventoryFail = false;
    trashFail = false;
    transfers = 0;
    disconnects = 0;
    deletedFiles.clear();
    localStorage.removeItem("qa.drive.deleted");
    localStorage.setItem("qa.drive.connected", "true");
    localStorage.setItem("qa.drive.enabled", "true");
    drive.clearToken();
    await loadAudioSync(api);
    return interrupt
      ? "Ready: interrupted download fixture"
      : "Ready: complete download fixture";
  }
  return (
    <main
      className="qa-downloads p-4 space-y-3"
      style={{
        paddingTop: "calc(env(safe-area-inset-top) + 16px)",
        paddingBottom: "calc(env(safe-area-inset-bottom) + 16px)",
      }}
    >
      <style>
        {`.qa-downloads > button { display:block; padding:8px 12px; ` +
          `border:1px solid #63717c; border-radius:8px; margin:10px 0; } ` +
          `.qa-downloads > .screen { min-height:0; height:auto; }`}
      </style>
      <h1>Drive preservation QA</h1>
      <p>Original fixtures only. No personal history or Drive changes.</p>
      <button onClick={() => void run(() => prepare())}>
        Prepare complete fixture
      </button>
      <button onClick={() => void run(() => prepare(true))}>
        Prepare interrupted fixture
      </button>
      <button
        onClick={() => {
          inventoryFail = true;
          setTick((t) => t + 1);
        }}
      >
        Fail inventory
      </button>
      <button
        onClick={() => {
          trashFail = true;
          setTick((t) => t + 1);
        }}
      >
        Fail Drive deletion
      </button>
      <button
        onClick={() =>
          void run(async () => {
            if ((await downloads.list()).length !== 0)
              throw Error("Downloaded index still contains an episode");
            return "PASS: downloaded index empty";
          })
        }
      >
        Check empty downloads
      </button>
      <button
        onClick={() =>
          void run(async () => {
            fail = false;
            inventoryFail = false;
            trashFail = false;
            return "Retry enabled";
          })
        }
      >
        Allow retry
      </button>
      <button
        onClick={() =>
          void run(async () => {
            const invalid = {
              ...ep,
              captureId: "qa-corrupt",
              audioRevision: "b".repeat(32),
            };
            try {
              await downloads.download(driveLibraryEpisode(invalid));
              throw Error("Bad checksum accepted");
            } catch (e) {
              if (!String(e).includes("does not match Drive")) throw e;
              return "PASS: native checksum mismatch rejected";
            }
          })
        }
      >
        Check corrupt download
      </button>
      <button
        onClick={() =>
          void run(async () => {
            const saved = await downloads.list();
            if (
              saved.length !== 1 ||
              !(await downloads.verify(driveLibraryEpisode(ep)))
            )
              throw Error("Saved file verification");
            const sidecar = await mobileSidecar(driveLibraryEpisode(ep));
            if (sidecar.lines.length !== ep.lineCount)
              throw Error("Transcript missing");
            if (!connected) {
              const { episodes } = await immersionLibrary();
              const link = await episodeByDriveFile(ep.audioFileId);
              if (
                !episodes.some((item) => item.captureId === ep.captureId) ||
                link?.captureId !== ep.captureId
              )
                throw Error("Offline recording missing from practice or link");
            }
            const old = api.token;
            try {
              api.setToken("dev:other-download-qa");
              if ((await downloads.list()).length) throw Error("Account leak");
            } finally {
              api.setToken(old ?? "");
            }
            return (
              `PASS: saved audio, transcript, recap, integrity, ` +
              `account isolation; connected ${connected}`
            );
          })
        }
      >
        Verify saved files
      </button>
      <button
        onClick={() =>
          void run(async () => {
            player?.pause();
            const saved = await downloads.list();
            setMix(
              saved.map((item) => ({
                ...driveLibraryEpisode(item),
                playback: "saved" as const,
              })),
            );
            return "Using downloaded recordings only";
          })
        }
      >
        Offline mix
      </button>
      {mix && (
        <OfflineMix
          episodes={mix}
          owner={readingAccountScope()}
          lang="en"
          close={() => setMix(undefined)}
        />
      )}
      <button onClick={() => location.reload()}>Restart QA page</button>
      <p role="status">{status}</p>
      <TransferStatus />
      <DriveSyncSection
        key={tick}
        openExternal={() => {
          throw Error("No real OAuth in QA");
        }}
      />
      <LibraryStatus />
      <EpisodeList
        onBack={() => {}}
        onOpenTakes={() => {}}
        onOpen={(episode) =>
          void run(async () => {
            const transcript = await mobileSidecar(episode),
              source = await mobileAudio(episode);
            const audio = nativeAudio(source.url);
            audio.addEventListener("timeupdate", () =>
              setPosition(`Playback ${Math.floor(audio.currentTime)} seconds`),
            );
            setPlayer(audio);
            await audio.play();
            return `Playing saved transcript: ${transcript.lines[0].text}`;
          })
        }
      />
      <p>{position}</p>
      <button
        onClick={() => {
          player?.pause();
          setStatus("Playback stopped");
        }}
      >
        Stop playback
      </button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
