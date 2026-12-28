import { expect, type Locator } from "@playwright/test";

import {
  minimumContrast,
  type ContrastRole,
} from "../../../packages/ui/src/coast/contrast";

// Measure resolved colors after the browser has applied layout, theme,
// inheritance and alpha. Reject unsupported surfaces instead of guessing.
export async function contrast(target: Locator, role: ContrastRole) {
  await expect(target).toBeVisible();
  const result = await target.evaluate((el, role) => {
    const ctx = document.createElement("canvas").getContext("2d")!;
    const style = getComputedStyle(
      el,
      role === "placeholder" ? "::placeholder" : null,
    );
    const focus = role === "focus";
    if (
      focus &&
      (!el.matches(":focus-visible") || !parseFloat(style.outlineWidth))
    ) {
      throw Error("Missing visible focus indicator");
    }
    const layers: string[] = [];
    let opaque = false;
    for (let p: Element | null = el; p;) {
      const css = getComputedStyle(p);
      if (css.opacity !== "1") {
        throw Error("Content dimmed by " + p.tagName + "." + p.className);
      }
      // The offset outline sits outside the control, on its parent.
      if (!opaque && !(focus && p === el)) {
        if (css.backgroundImage !== "none") {
          throw Error("Use a pixel reference for artwork");
        }
        layers.unshift(css.backgroundColor);
        opaque = css.backgroundColor.startsWith("rgb(");
      }
      p = p.parentElement ?? (p.getRootNode() as ShadowRoot).host;
    }
    if (!opaque) throw Error("Missing opaque background");
    function luminance() {
      const rgb = ctx.getImageData(0, 0, 1, 1).data;
      return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const v = rgb[i] / 255;
        const c = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        return sum + c * weight;
      }, 0);
    }
    for (const color of layers) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
    }
    const bg = luminance() + 0.05;
    if (style.opacity !== "1") throw Error("Dimmed foreground");
    const color = focus ? style.outlineColor : style.color;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const fg = luminance() + 0.05;
    return { color, ratio: Math.max(bg / fg, fg / bg) };
  }, role);
  expect
    .soft(result.ratio, target + " " + role + " " + result.color)
    .toBeGreaterThanOrEqual(minimumContrast[role]);
}
