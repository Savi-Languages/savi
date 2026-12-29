// The desktop Drive upload loop: enumerate local episodes, upload each to the
// user's own Google Drive, and — only after every file's checksum is verified
// in Drive — ask the daemon to delete the local copies. Modeled on sync.ts
// (the outbox drain): the daemon holds no cloud credential; this signed-in
// client does all the cloud/Drive I/O.
//
// Invariants:
// - Toggle-off / signed-out / not-connected all take the SAME early return
//   (0 uploaded), so "sync off" is the same code path as offline.
// - A file is uploaded then VERIFIED (Drive's md5Checksum vs the daemon's
//   sync-manifest md5) before the episode is deleted. A mismatch never
//   deletes anything.
// - audio is uploaded LAST, so a half-synced episode (missing audio) stays
//   invisible to readers, which require audio+sidecar.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  fitId,
  fitProp,
  isAudioSyncLoaded,
  isAudioSyncLoadFailed,
  setDriveSyncStatus,
} from "@savi/ui";
import { type DriveSyncDeps, POLL_MS } from "./drive/metadata";
import { tauriDeps } from "./drive/transport";
import { driveSyncCycle } from "./drive/cycle";
export { driveSyncCycle } from "./drive/cycle";

export {
  type SourceSpan,
  coverageAddedMs,
  sidecarSpans,
  type DriveSyncResult,
  type DriveSyncDeps,
  identityDescription,
} from "./drive/metadata";

export { fitId, fitProp };

/**
 * Start the background upload loop while signed in. Interval + focus/visibility
 * (a hidden webview throttles timers). Backs off exponentially on a Google rate
 * limit. Returns a cleanup fn (call on sign-out / unmount).
 */
export function startDriveSyncLoop(
  deps: DriveSyncDeps = tauriDeps(),
): () => void {
  let stopped = false;
  let running = false;
  let backoffMs = 0;
  let nextAllowedAt = 0;
  let lastLogged = "";

  // One line per CHANGE in what the cycle is doing (including which early
  // gate is holding it shut) — a loop early-returning on a disabled toggle
  // for weeks is otherwise indistinguishable from one uploading happily.
  function logCycle(line: string): void {
    if (line === lastLogged) return;
    lastLogged = line;
    void invoke("log_drive_cycle", { line }).catch(() => {});
  }

  function gateReason(): string {
    if (!deps.cloudToken()) return "idle: signed out";
    // The DEFAULT settings are indistinguishable from a real "sync off" —
    // and the default is what a failed or still-pending cloud load leaves in
    // place. Say which it is: "toggle is OFF" pointed a night's debugging at
    // a checkbox when the row simply hadn't loaded yet.
    if (isAudioSyncLoadFailed())
      return (
        "idle: settings load FAILED — cloud unreachable, sync defaults " + "off"
      );
    if (!isAudioSyncLoaded())
      return "idle: settings still loading from the cloud";
    const cfg = deps.settings();
    if (!cfg.enabled) return "idle: sync toggle is OFF";
    if (!cfg.vaultFolderId) return "idle: no vault folder chosen";
    return "idle: nothing to do";
  }

  async function tick(): Promise<void> {
    if (running || stopped) return;
    if (backoffMs > 0 && deps.now() < nextAllowedAt) return;
    running = true;
    setDriveSyncStatus({ active: true });
    try {
      const result = await driveSyncCycle(deps, () => stopped);
      if (stopped) return;
      // Surface non-idle cycles on the shell's stderr (savi's terminal). The
      // drawer shows notes and waiting/kept counts but NOT failures — a cycle
      // that fails every upload otherwise reports nothing anywhere.
      if (
        result.uploaded ||
        result.deleted ||
        result.failed ||
        result.rateLimited ||
        result.note ||
        result.firstError
      ) {
        logCycle(
          `uploaded ${result.uploaded}, deleted ${result.deleted}, failed ` +
            `${result.failed}` +
            (result.rateLimited ? ", rate-limited" : "") +
            (result.note ? ` — ${result.note}` : "") +
            (result.firstError ? ` — first error: ${result.firstError}` : ""),
        );
      } else {
        logCycle(gateReason());
      }
      if (result.rateLimited) {
        backoffMs = backoffMs === 0 ? 1000 : Math.min(backoffMs * 2, 64_000);
        nextAllowedAt = deps.now() + backoffMs;
      } else {
        backoffMs = 0;
      }
      // Publish a snapshot the settings drawer can show.
      const now = deps.now();
      setDriveSyncStatus({
        active: false,
        lastCycleAtMs: now,
        waiting: result.waiting,
        keptLocal: result.keptLocal,
        note:
          [
            result.note,
            result.rateLimited && "Google rate limit. Retrying shortly.",
          ]
            .filter(Boolean)
            .join(" ") || null,
        ...(result.uploaded > 0 || result.deleted > 0
          ? { lastUploadedAtMs: now }
          : {}),
      });
    } catch {
      // Unexpected error — idle until the next tick.
      if (!stopped) setDriveSyncStatus({ active: false });
    } finally {
      running = false;
    }
  }

  const timer = window.setInterval(() => void tick(), POLL_MS);
  // The SHELL's clock too (savi#40): this interval suspends with the hidden
  // window — a tray app's resting state — but the shell's sync loop emits a
  // wake on its own tokio timer, and event delivery still runs in a hidden
  // webview. The interval stays as a fallback for hosts without the emitter;
  // `running` + the backoff gate dedupe any overlap.
  const shellWake: Promise<() => void> = listen(
    "savi://drive-tick",
    () => void tick(),
  ).catch(
    () => () => {}, // non-Tauri host (tests) — no shell to listen to
  );
  const onWake = (): void => {
    if (!document.hidden) void tick();
  };
  window.addEventListener("focus", onWake);
  document.addEventListener("visibilitychange", onWake);
  void tick();

  return () => {
    stopped = true;
    // The next account must not inherit this loop's diagnostics.
    setDriveSyncStatus({
      active: false,
      note: null,
      lastCycleAtMs: null,
      lastUploadedAtMs: null,
      waiting: 0,
      keptLocal: 0,
    });
    window.clearInterval(timer);
    void shellWake.then((un) => un());
    window.removeEventListener("focus", onWake);
    document.removeEventListener("visibilitychange", onWake);
  };
}
