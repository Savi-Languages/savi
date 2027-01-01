// @savi/ui — the shared learning UI, a PURE LIBRARY consumed as source by the
// app hosts (apps/web, apps/desktop). It is not independently built or run:
// each host renders it behind its own <AuthGate>, after configuring the backend
// on the shared `api` singleton (`api.setBaseUrl(<cloud-url>)` etc.). Run the
// UI via a host — `pnpm --filter @savi/web dev` or `pnpm dev` (desktop).

export type { LanguagePackClient } from "./views/LanguagePack";
export type { SpeechModelClient } from "./views/BackgroundModel";
export { default as App } from "./App";
// Individual views are also exported so a host can compose a subset.
// `api` = cloud (words); `daemonApi` = local daemon (re-listen). The desktop
// host configures daemonApi from its embedded daemon. `drive` = the user's own
// Google Drive (audio sync); the desktop host swaps in its Tauri fetch.
export { api, daemonApi, drive, drainSoon } from "./lib/instances";
export { ApiClient, ApiError, describeError } from "./lib/api";
export { configureArticleReader } from "./lib/articleReader";
export { configureYouTubePreview } from "./lib/youTubePreview";
export { fitId, fitProp } from "./lib/driveProperties";
export { DriveClient, DriveError } from "./lib/drive";
export type { DriveFile, MintedToken, SaviAppProperties } from "./lib/drive";
export { bytesToBase64 } from "./lib/restoreFromDrive";
export {
  getAudioSync,
  getAudioSyncForSession,
  isAudioSyncLoaded,
  isAudioSyncLoadFailed,
  loadAudioSync,
  resetAudioSync,
  updateAudioSync,
  useAudioSync,
} from "./lib/audioSyncSettings";
// The roaming target language. Exported so a host can react to it — the
// desktop scopes its daemon's ambient capture to whatever this says.
export {
  getAppLang,
  subscribeToAppLang,
  useAppLang,
  LANGS,
  LANG_NAMES,
} from "./lib/appLang";
export { setDriveSyncStatus, useDriveSyncStatus } from "./lib/driveSyncStatus";
export { markEpisodeOpen, openEpisodeIds } from "./lib/openEpisodes";
export { analyticsEnabled, subscribeToAnalyticsEvents } from "./lib/analytics";
export type { AnalyticsEnv, SaviAnalyticsEvent } from "./lib/analytics";
export {
  POSTHOG_PRIVACY_CONFIG,
  redactCapturedEvent,
} from "./lib/analyticsPrivacy";
export type * from "./lib/types";

// Auth (cloud clients only — web + future mobile + the desktop's sync setup).
// Separate from the views, which stay backend-agnostic. `<AuthGate>` is the
// SHARED gate (login / token sync / loading) every host uses identically; the
// lower-level `<LoginForm>` / `useSession` are exposed for bespoke flows.
export { createAuthClient } from "./auth/client";
export { default as AuthGate } from "./auth/AuthGate";
export { default as AuthMessage } from "./auth/AuthMessage";
export { default as LoginForm } from "./auth/LoginForm";
export { useSession } from "./auth/useSession";
export type { Session, SupabaseClient } from "./auth/client";

// Netflix import, for the web QA page (apps/web/qa/review.tsx), which renders
// these two in isolation at phone width. Exported rather than reached for by
// relative path: `../../../packages/ui/src/views/…` does not fit 80 columns
// and cannot be wrapped, since an import specifier takes no continuation.
export { default as NetflixImportSection } from "./views/NetflixImportSection";
export { default as NetflixImportPreview } from "./views/NetflixImportPreview";
export type { NetflixPreviewRow } from "./lib/netflixPreview";
export { prepareEpisodeVocabulary } from "./lib/reviewPreparation";
