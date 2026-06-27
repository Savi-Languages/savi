/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Cloud API base URL the web client points at (e.g. https://api.savi.app). */
  readonly VITE_SAVI_API_URL?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
