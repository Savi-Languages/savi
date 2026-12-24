// One-off: bring already-synced Drive audio up to the current format —
// fragmented MP4 (0.29.0) WITH an up-front `sidx` index (0.76.6). Without the
// index a browser streaming the file cannot learn its length or seek ahead
// (see crates/savi-daemon/src/fmp4_index.rs). The pass converts plain files
// and old fragmented ones alike; files already current cost an 8 KB check.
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

/** The current format: fragmented AND carrying a `sidx` before the first
 *  `moof`. Matches the daemon's `condense::is_indexed_fragmented_mp4`. */
export function isIndexedFragmentedMp4(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  let sidx = false;
  while (off + 8 <= bytes.byteLength) {
    const size = view.getUint32(off);
    const type = String.fromCharCode(
      bytes[off + 4],
      bytes[off + 5],
      bytes[off + 6],
      bytes[off + 7],
    );
    if (type === "sidx") sidx = true;
    if (type === "moof") return sidx;
    if (size < 8) return false;
    off += size;
  }
  return false;
}

/** Enough to see the init and the (grouped, < 3 KB) index of a current file. */
const HEAD_CHECK_BYTES = 8 * 1024;

export interface FragmentMigrationDeps {
  getDaemon: () => Promise<{ url: string; token: string }>;
  drive: Pick<DriveClient, "getMedia" | "resumableUpdate">;
  /** Has this pass already completed for the connected Drive? */
  isDone: () => Promise<boolean>;
  /** The raw Drive listing. Raw, not assembled episodes: `resumableUpdate`
   *  requires the file's `appProperties`, and only the listing carries them
   *  verbatim. Reconstructing them from an episode record would silently drop
   *  any property this version of the client does not model — and those
   *  properties are the entire link between a Drive file and its episode. */
  files: () => Promise<DriveFile[]>;
  fetchFn: typeof fetch;
  /** For the one request that carries a whole episode TO the daemon. The
   *  Tauri HTTP plugin (`fetchFn`) sends a request body to Rust as a JSON
   *  array with one number per byte, so a 50 MB file became a ~200 MB string
   *  and froze the webview. The webview's own fetch sends it as bytes; the
   *  daemon allows the webview's origin on this route (CORS). Absent, or
   *  failing before the request is sent, `fetchFn` is used. */
  bulkFetchFn?: typeof fetch;
  /** Called once the whole pass succeeded, to stamp the connection. */
  markDone: (atMs: number) => Promise<void>;
  now: () => number;
}

export interface FragmentMigrationResult {
  converted: number;
  /** Already in the current (indexed) format: left untouched. */
  alreadyCurrent: number;
  failed: number;
  /** True when the connection was stamped — only after a clean pass. */
  completed: boolean;
}

/** Bring one file's bytes to the current format through the local daemon
 *  (`POST /v2/audio/fragment`: index insertion, or a stream-copy remux). */
async function fragmentViaDaemon(
  deps: FragmentMigrationDeps,
  bytes: Uint8Array,
): Promise<Uint8Array> {
  const { url, token } = await deps.getDaemon();
  const send = (fetchFn: typeof fetch) =>
    fetchFn(`${url}/v2/audio/fragment`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "audio/mp4",
      },
      body: bytes as unknown as BodyInit,
    });
  let res: Response;
  try {
    res = await send(deps.bulkFetchFn ?? deps.fetchFn);
  } catch (e) {
    // A TypeError is fetch's "never got a response": a CORS refusal or an
    // unreachable scheme. Stateless and idempotent on the daemon, so
    // resending it the slow way is safe.
    if (!deps.bulkFetchFn || !(e instanceof TypeError)) throw e;
    res = await send(deps.fetchFn);
  }
  if (!res.ok) throw new Error(`daemon fragment ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Convert every Drive audio file not yet in the current format, in place.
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
  active = () => true,
): Promise<FragmentMigrationResult> {
  const files = await deps.files();
  // Audio and recap are the two streamed kinds; sidecars and subtitles are
  // JSON/text and have nothing to fragment.
  const audio = files.filter(
    (f) =>
      f.appProperties?.saviType === "audio" ||
      f.appProperties?.saviType === "recap",
  );
  let converted = 0;
  let alreadyCurrent = 0;
  let failed = 0;

  for (const file of audio) {
    try {
      // The head alone says whether a file is current: don't download a whole
      // episode to learn there is nothing to do.
      if (!active()) break;
      const head = await deps.drive.getMedia(
        file.id,
        `bytes=0-${HEAD_CHECK_BYTES - 1}`,
      );
      if (
        head.ok &&
        isIndexedFragmentedMp4(new Uint8Array(await head.arrayBuffer()))
      ) {
        alreadyCurrent += 1;
        continue;
      }
      if (!active()) break;
      const res = await deps.drive.getMedia(file.id);
      if (!res.ok) throw new Error(`Drive get ${res.status}`);
      const original = new Uint8Array(await res.arrayBuffer());
      if (isIndexedFragmentedMp4(original)) {
        alreadyCurrent += 1;
        continue;
      }
      if (!active()) break;
      const fragmented = await fragmentViaDaemon(deps, original);
      // Belt and braces: never write back something that is not actually in
      // the current format, or a "successful" pass would achieve nothing and
      // then stamp itself done, making the failure permanent.
      if (!isIndexedFragmentedMp4(fragmented))
        throw new Error("daemon returned audio without the index");
      if (!active()) break;
      await deps.drive.resumableUpdate(file.id, fragmented, "audio/mp4", {
        appProperties: (file.appProperties ?? {}) as SaviAppProperties,
      });
      converted += 1;
    } catch {
      failed += 1;
    }
  }

  const completed = failed === 0 && active();
  if (completed) await deps.markDone(deps.now());
  return { converted, alreadyCurrent, failed, completed };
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
export function startFragmentMigration(
  deps?: FragmentMigrationDeps,
): () => void {
  let stopped = false;
  const timer = setTimeout(() => {
    if (stopped) return;
    const owner = api.token;
    const vault = currentVault();
    const active = () =>
      !stopped &&
      api.token === owner &&
      getAudioSync().enabled &&
      vault === currentVault();
    void (async () => {
      try {
        const settings = getAudioSync();
        // `null`/absent = never run. A different Drive means different files,
        // so a reconnect legitimately re-runs.
        if (!settings.enabled) return;
        if (!api.token) return;
        const d = deps ?? tauriMigrationDeps();
        const done = await d.isDone();
        if (!active()) return;
        if (done) {
          // Already done on a previous launch — say so, rather than leaving
          // the user with no way to tell it ever happened.
          setDriveSyncStatus({ fragmentMigration: "done" });
          return;
        }

        setDriveSyncStatus({ fragmentMigration: "running" });
        const result = await fragmentDriveAudio(d, active);
        if (!active()) return;
        setDriveSyncStatus({
          // "done" only on a clean pass — the same rule the stamp follows, so
          // the UI can never claim completion the flag does not back.
          fragmentMigration: result.completed ? "done" : "idle",
          fragmentConverted: result.converted,
          fragmentFailed: result.failed,
        });
        console.info(
          `savi: audio migration — ${result.converted} converted, ` +
            `${result.alreadyCurrent} already current, ` +
            `${result.failed} failed`,
        );
      } catch {
        if (!active()) return;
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

/**
 * Where the pass records that it finished: its OWN settings row, not a field
 * on `audioSync`. Clients up to 0.76.5 rewrite `audioSync` with only the
 * fields they know, so a new field there would be silently erased by any
 * older device and the whole Drive pass would run again. Scoped to the Drive
 * vault folder, because a different Drive holds different files.
 */
const INDEX_MIGRATION_KEY = "audioIndexMigration";
interface IndexMigrationStamp {
  vaultFolderId: string | null;
  completedAtMs: number;
}
const currentVault = (): string | null => getAudioSync().vaultFolderId;

function tauriMigrationDeps(): FragmentMigrationDeps {
  return {
    getDaemon: async () => {
      const info = await invoke<{ url: string; token: string }>(
        "get_server_info",
      );
      return { url: info.url, token: info.token };
    },
    drive: driveSingleton,
    files: () => driveSingleton.listSaviFiles(),
    fetchFn: (input, init) => tauriFetch(input as string | URL | Request, init),
    bulkFetchFn: (input, init) => window.fetch(input, init),
    isDone: async () => {
      const row = (await api.getSettings()).settings[INDEX_MIGRATION_KEY];
      const v = row?.value as Partial<IndexMigrationStamp> | undefined;
      return (
        typeof v?.completedAtMs === "number" &&
        v.vaultFolderId === currentVault()
      );
    },
    markDone: async (atMs) => {
      const stamp: IndexMigrationStamp = {
        vaultFolderId: currentVault(),
        completedAtMs: atMs,
      };
      await api.putSetting(INDEX_MIGRATION_KEY, stamp, atMs);
    },
    now: () => Date.now(),
  };
}
