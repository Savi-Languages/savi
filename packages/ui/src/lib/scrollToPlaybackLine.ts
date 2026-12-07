/** Follow the current line using the learner's current motion preference. */
export function scrollToPlaybackLine(line: Element | null | undefined) {
  if (!line) return;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  line.scrollIntoView({
    block: "center",
    behavior: reduce ? "instant" : "smooth",
  });
}
