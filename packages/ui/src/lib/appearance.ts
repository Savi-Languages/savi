export type AppearanceMode = "light" | "dark" | "system";
const key = "soak.appearance";

function initialMode(): AppearanceMode {
  try {
    const saved = localStorage.getItem(key);
    if (saved === "light" || saved === "system") return saved;
  } catch {
    // Storage may be blocked in a webview.
  }
  return "dark";
}

let mode = initialMode();
const system =
  typeof window !== "undefined"
    ? window.matchMedia?.("(prefers-color-scheme: dark)")
    : undefined;

function apply() {
  if (typeof document === "undefined") return;
  const automatic = system?.matches ? "dark" : "light";
  document.documentElement.dataset.coast = mode === "system" ? automatic : mode;
}

export function appearance() {
  return mode;
}

export function changeAppearance(next: AppearanceMode) {
  mode = next;
  apply();
  try {
    localStorage.setItem(key, next);
  } catch {
    // Keep the choice for this session.
  }
}

system?.addEventListener?.("change", apply);
apply();

const motionKey = "soak.reduceMotion";
export function changeMotion(reduce: boolean) {
  document.documentElement.toggleAttribute("data-reduce-motion", reduce);
  try {
    localStorage.setItem(motionKey, String(reduce));
  } catch {
    // The current document still honors the selection.
  }
}
if (typeof document !== "undefined") {
  try {
    document.documentElement.toggleAttribute(
      "data-reduce-motion",
      localStorage.getItem(motionKey) === "true",
    );
  } catch {
    // The operating system preference still applies.
  }
}
