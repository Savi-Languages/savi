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
  const width = root.clientWidth;
  const height = root.clientHeight;
  const windowWidth = window.innerWidth;
  const windowHeight = window.innerHeight;
  const scrollTop = root.scrollTop;
  const resize =
    typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver(checkSize);
  resize?.observe(root);

  function checkSize() {
    if (
      root.clientWidth !== width ||
      root.clientHeight !== height ||
      window.innerWidth !== windowWidth ||
      window.innerHeight !== windowHeight
    ) {
      restore();
    }
  }
  function checkScroll() {
    // Delayed scroll events from the opening gesture can arrive after the
    // sheet opens. Restore only when the transcript has actually moved.
    if (Math.abs(root.scrollTop - scrollTop) >= 1) restore();
  }
  function restore() {
    resize?.disconnect();
    for (const row of paused.keys()) {
      delete row.dataset.studyOffscreen;
      row.style.removeProperty("--study-row-height");
    }
    paused.clear();
    root.removeEventListener("scroll", checkScroll);
    window.removeEventListener("resize", checkSize);
    viewport?.removeEventListener("resize", checkSize);
  }
  root.addEventListener("scroll", checkScroll, { passive: true });
  window.addEventListener("resize", checkSize);
  viewport?.addEventListener("resize", checkSize);
  return restore;
}
