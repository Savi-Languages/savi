/** Keep distant captions out of layout before a modal makes the page inert. */
export function suspendDistantTranscriptRows(root: HTMLElement) {
  if (!globalThis.CSS?.supports("content-visibility", "hidden")) return;
  const bounds = root.getBoundingClientRect();
  if (!bounds.height || root.scrollHeight <= 3 * bounds.height) return;
  const paused = new Map<HTMLElement, number>();
  for (const row of root.querySelectorAll<HTMLElement>(".line")) {
    const { top, bottom, height } = row.getBoundingClientRect();
    if (
      top > bounds.bottom + bounds.height ||
      bottom < bounds.top - bounds.height
    ) {
      paused.set(row, height);
    }
  }
  if (!paused.size) return;
  for (const [row, height] of paused) {
    row.style.setProperty("--study-row-height", height + "px");
    row.dataset.studyOffscreen = "";
  }
  const viewport = window.visualViewport;
  let resize: ResizeObserver | undefined;
  if (typeof ResizeObserver !== "undefined") {
    resize = new ResizeObserver(() => {
      const { width, height } = root.getBoundingClientRect();
      if (width !== bounds.width || height !== bounds.height) restore();
    });
    resize.observe(root);
  }
  function restore() {
    resize?.disconnect();
    for (const row of paused.keys()) {
      delete row.dataset.studyOffscreen;
      row.style.removeProperty("--study-row-height");
    }
    paused.clear();
    root.removeEventListener("scroll", restore);
    window.removeEventListener("resize", restore);
    viewport?.removeEventListener("resize", restore);
  }
  root.addEventListener("scroll", restore, { passive: true });
  window.addEventListener("resize", restore);
  viewport?.addEventListener("resize", restore);
  return restore;
}
