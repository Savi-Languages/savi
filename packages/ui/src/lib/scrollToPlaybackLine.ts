/** Follow the current line using the learner's current motion preference. */
export function scrollToPlaybackLine(line: Element | null | undefined) {
  if (!line) return;
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  line.scrollIntoView({
    block: "center",
    behavior: motion?.matches ? "instant" : "smooth",
  });
}
