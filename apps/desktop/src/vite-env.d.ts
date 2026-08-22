/// <reference types="vite/client" />

// Build identity injected by vite.config.ts `define`. Declared so the values
// are typed at every use rather than each site asserting its own shape.
declare const __SAVI_VERSION__: string;
declare const __SAVI_PLATFORM__: string;
declare const __SAVI_ARCH__: string;
