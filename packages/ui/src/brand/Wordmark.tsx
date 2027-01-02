import { draw } from "@savi/shared/brand/draw";
import light from "@savi/shared/brand/light/wordmark.svg?raw";
import dark from "@savi/shared/brand/dark/wordmark.svg?raw";

function renderMark(host: HTMLSpanElement | null) {
  if (!host) return;
  draw(host, host.dataset.tone === "dark" ? dark : light);
}

export default function Wordmark() {
  return (
    <span className="soak-wordmark" role="img" aria-label="Soak">
      <span data-tone="light" ref={renderMark} />
      <span data-tone="dark" ref={renderMark} />
    </span>
  );
}
