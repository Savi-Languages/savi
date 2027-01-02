// Also embedded in the HTML head by the three host builds. Keep this
// function self-contained so first paint and React read identical settings.
export function launchAppearance(): "light" | "dark" | "system" {
  let mode: "light" | "dark" | "system" = "dark";
  if (typeof document === "undefined") return mode;
  const root = document.documentElement;
  try {
    const choice = localStorage.getItem("soak.appearance");
    if (choice === "light" || choice === "system") mode = choice;
    root.toggleAttribute(
      "data-reduce-motion",
      localStorage.getItem("soak.reduceMotion") === "true",
    );
  } catch {
    // Storage can be disabled. Keep the default and OS motion preference.
  }
  root.dataset.coast =
    mode === "system"
      ? window.matchMedia?.("(prefers-color-scheme: dark)")?.matches
        ? "dark"
        : "light"
      : mode;
  return mode;
}
