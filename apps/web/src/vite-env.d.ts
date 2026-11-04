/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Cloud API base URL the web client points at
   *  (e.g. https://api.savi.app). */
  readonly VITE_SAVI_API_URL?: string;
  readonly VITE_POSTHOG_KEY?: string;
  readonly VITE_POSTHOG_HOST?: string;
  /** Set to "1" by `dev-local.sh --db`, the runs against real data, so they
   *  report; every other dev run stays silent. */
  readonly VITE_POSTHOG_ENABLE_IN_DEV?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

// Injected by vite.config.ts `define` — the deploy this bundle came from.
declare const __SAVI_VERSION__: string;
