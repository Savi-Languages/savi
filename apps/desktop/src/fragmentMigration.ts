// One-off: bring already-synced Drive audio up to the fragmented-MP4 format
// that 0.29.0 made standard for new captures.
//
// Local files were converted by scripts/fragment-library-audio.sh. Drive files
// cannot be, because the credential for them lives in this webview and nowhere
// a shell script can reach — the same separation that makes the daemon
// credential-free. So the work is split three ways and this module is the
// middle of it:
//
//   this client   downloads from Drive and uploads back  (holds the token)
//   the daemon    remuxes bytes via ffmpeg               (holds no token)
//   Drive         keeps the same file id and metadata     (resumableUpdate)
//
// It is a stream copy — no re-encode. Files already fragmented are skipped, so
// a partial run costs nothing to resume, and the whole thing is a no-op once
// the connection is marked done.
//
// Desktop-only: it needs the daemon for ffmpeg. Web never migrates; it reads
// whatever format the file is in.

import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import {
  api,
  drive as driveSingleton,
  getAudioSync,
  setDriveSyncStatus,
  updateAudioSync,
} from "@savi/ui";
import type { DriveClient, DriveFile, SaviAppProperties } from "@savi/ui";

/** Does this MP4 already carry fragments (`moof`)? Structural, matching the
 *  daemon's `condense::is_fragmented_mp4` — a filename or a marker file could
 *  disagree with the bytes, and the bytes are what a player has to decode. */
export function isFragmentedMp4(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  while (off + 8 <= bytes.byteLength) {
    const size = view.getUint32(off);
    const type = String.fromCharCode(
      bytes[off + 4],
      bytes[off + 5],
      bytes[off + 6],
      bytes[off + 7],
    );
    if (type === "moof") return true;
    if (size < 8) return false; // malformed; never loop forever on Drive bytes
    off += size;
  }
  return false;
}

export interface FragmentMigrationDeps {
  getDaemon: () => Promise<{ url: string; token: string }>;
  drive: Pick<DriveClient, "getMedia" | "resumableUpdate">;
  /** The raw Drive listing. Raw, not assembled episodes: `resumableUpdate`
   *  requires the file's `appProperties`, and only the listing carries them
   *  verbatim. Reconstructing them from an episode record would silently drop
   *  any property this version of the client does not model — and those
   *  properties are the entire link between a Drive file and its episode. */
  files: () => Promise<DriveFile[]>;
  fetchFn: typeof fetch;
  /** Called once the whole pass succeeded, to stamp the connection. */
  markDone: (atMs: number) => Promise<void>;
  now: () => number;
}

export interface FragmentMigrationResult {
  converted: number;
  alreadyFragmented: number;
  failed: number;
  /** True when the connection was stamped — only after a clean pass. */
  completed: boolean;
}

/** Remux one file's bytes through the local daemon. */
async function fragmentViaDaemon(
  deps: FragmentMigrationDeps,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const { url, token } = await deps.getDaemon();
  const res = await deps.fetchFn(`${url}/v2/audio/fragment`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "audio/mp4" },
    body: bytes as unknown as BodyInit,
  });
  if (!res.ok) throw new Error(`daemon fragment ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Convert every un-fragmented Drive audio file in place.
 *
 * `resumableUpdate` replaces CONTENT and keeps the file id, so `appProperties`
 * (`saviCaptureId`, `saviType`, …) survive untouched — losing those would
 * orphan the episode from the library assembly far more damagingly than the
 * old format ever cost.
 *
 * A file that fails is left exactly as it was and the pass is not marked
 * complete, so the next launch retries only what is still unconverted.
 */
export async function fragmentDriveAudio(
  deps: FragmentMigrationDeps,
): Promise<FragmentMigrationResult> {
  const files = await deps.files();
  // Audio and recap are the two streamed kinds; sidecars and subtitles are
  // JSON/text and have nothing to fragment.
  const audio = files.filter(
    (f) => f.appProperties?.saviType === "audio" || f.appProperties?.saviType === "recap",
  );
  let converted = 0;
  let alreadyFragmented = 0;
  let failed = 0;

  for (const file of audio) {
    try {
      const res = await deps.drive.getMedia(file.id);
      if (!res.ok) throw new Error(`Drive get ${res.status}`);
      const original = new Uint8Array(await res.arrayBuffer());
      if (isFragmentedMp4(original)) {
        alreadyFragmented += 1;
        continue;
      }
      const fragmented = await fragmentViaDaemon(deps, original);
      // Belt and braces: never write back something that is not actually
      // fragmented, or a "successful" pass would achieve nothing and then
      // stamp itself done, making the failure permanent.
      if (!isFragmentedMp4(fragmented)) throw new Error("daemon returned unfragmented audio");
      await deps.drive.resumableUpdate(file.id, fragmented, "audio/mp4", {
        appProperties: (file.appProperties ?? {}) as SaviAppProperties,
      });
      converted += 1;
    } catch {
      failed += 1;
    }
  }

  const completed = failed === 0;
  if (completed) await deps.markDone(deps.now());
  return { converted, alreadyFragmented, failed, completed };
}

/**
 * Run the migration once per Drive connection, in the background.
 *
 * Gated three ways, all of which must hold: Drive sync is on, the user is
 * signed in, and this connection has not already been stamped. It is scheduled
 * rather than run inline so a slow pass over a large library never delays the
 * app becoming usable — the only user-visible effect of it not having run yet
 * is that a clip costs more bytes than it needs to.
 */
export function startFragmentMigration(deps?: FragmentMigrationDeps): () => void {
  let stopped = false;
  const timer = setTimeout(() => {
    if (stopped) return;
    void (async () => {
      try {
        const settings = getAudioSync();
        // `null`/absent = never run. A different Drive means different files,
        // so a reconnect legitimately re-runs.
        if (!settings.enabled) return;
        if (settings.fragmentMigratedAtMs) {
          // Already done on a previous launch — say so, rather than leaving
          // the user with no way to tell it ever happened.
          setDriveSyncStatus({ fragmentMigration: "done" });
          return;
        }
        if (!api.token) return;

        setDriveSyncStatus({ fragmentMigration: "running" });
        const d = deps ?? tauriMigrationDeps();
        const result = await fragmentDriveAudio(d);
        setDriveSyncStatus({
          // "done" only on a clean pass — the same rule the stamp follows, so
          // the UI can never claim completion the flag does not back.
          fragmentMigration: result.completed ? "done" : "idle",
          fragmentConverted: result.converted,
          fragmentFailed: result.failed,
        });
        console.info(
          `savi: audio migration — ${result.converted} converted, ` +
            `${result.alreadyFragmented} already fragmented, ${result.failed} failed`,
        );
      } catch {
        // Never block startup on this; the next launch retries.
        setDriveSyncStatus({ fragmentMigration: "idle" });
      }
    })();
  }, STARTUP_DELAY_MS);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** Let the app finish signing in and settle before doing bulk Drive I/O. */
const STARTUP_DELAY_MS = 15_000;

function tauriMigrationDeps(): FragmentMigrationDeps {
  return {
    getDaemon: async () => {
      const info = await invoke<{ url: string; token: string }>("get_server_info");
      return { url: info.url, token: info.token };
    },
    drive: driveSingleton,
    files: () => driveSingleton.listSaviFiles(),
    fetchFn: (input, init) => tauriFetch(input as string | URL | Request, init),
    markDone: async (atMs) => {
      await updateAudioSync(api, { fragmentMigratedAtMs: atMs });
    },
    now: () => Date.now(),
  };
}
