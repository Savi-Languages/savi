/** Only for bundled Swell vectors. Keep IDs and SMIL styles local to the
 * mark, including on sites where CSP disallows image URLs. */
export function draw(host: HTMLElement, source: string) {
  const svg = new DOMParser().parseFromString(
    source,
    "image/svg+xml",
  ).documentElement;
  if (svg.localName !== "svg") throw new Error("Invalid Swell artwork");
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute("aria-hidden", "true");
  svg.style.display = "block";
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  root.replaceChildren(host.ownerDocument.importNode(svg, true));
}
