import type { Locator } from "@playwright/test";

// Coast Studio ?review#android/{shows,books,stats,vocabulary,saved}.
// Keep app labels, 48px targets and the offline host font. Never import the
// production theme or record an app screenshot as its own design reference.
export async function compareChoice(
  group: Locator,
  state: { library: boolean; selected: number; dark: boolean },
) {
  const page = group.page();
  const actual = await group.screenshot({
    animations: "disabled",
    scale: "css",
  });
  const target = await group.evaluateHandle((el, state) => {
    const { library, selected, dark } = state;
    // Derive width from the host layout. Copying the candidate's width
    // would make a narrowed switch indistinguishable from its reference.
    const host = document.createElement("div");
    host.dataset.visualReference = "choice";
    host.style.cssText = "display:block;width:100%;";
    const width = el.closest("#device")!.clientWidth;
    const wide = width >= 880;
    const weightSize = library
      ? "610 15px"
      : width <= 369
        ? "640 13px"
        : "640 14px";
    host.style.maxWidth = library ? "710px" : "500px";
    const root = host.attachShadow({ mode: "open" });
    const css = document.createElement("style");
    css.textContent = `
      div {
        display:${library ? "flex" : "grid"}; padding:4px; gap:2px;
        grid-template-columns:1fr 1.35fr 1fr;
        height:${library ? 43 : 46}px;box-sizing:border-box;
        border-radius:${wide ? 13 : 30}px;
        background:${dark ? "#192b42" : "#f1f5f9"};
      }
      button {
        display:inline-flex;align-items:center;justify-content:center;
        border:0; padding:0; background:transparent;
        box-sizing:border-box;
        flex:1 1 0; min-width:0; border-radius:${wide ? 10 : 30}px;
        letter-spacing:-.224px;
        font: ${weightSize}/1.32
          DM, "Segoe UI", system-ui,sans-serif;
        color:${dark ? "#aec3dc" : "#4b617e"};
      }
      .selected {
        color:${dark ? "#8ec0ff" : "#1658df"};
        background:${dark ? "#102139" : "#fff"};
        box-shadow:0 1px 5px #132e4c12,0 1px 2px #132e4c14;
      }`;
    const row = document.createElement("div");
    const labels = library
      ? ["Shows", "Books"]
      : ["Time", "Vocabulary", "Saved"];
    labels.forEach((label, i) => {
      const item = document.createElement("button");
      item.textContent = label;
      if (i === selected) item.className = "selected";
      row.append(item);
    });
    root.append(css, row);
    el.before(host);
    const display = el.style.display;
    el.style.display = "none";
    return { host, el, display };
  }, state);
  let expected: Buffer;
  try {
    // Preserve the surrounding page behind transparent rounded corners.
    expected = await page.locator("[data-visual-reference]").screenshot({
      animations: "disabled",
      scale: "css",
    });
  } finally {
    await target.evaluate(({ host, el, display }) => {
      el.style.display = display;
      host.remove();
    });
    await target.dispose();
  }

  const result = await page.evaluate(
    async ([actual, expected]) => {
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      async function pixels(png: string) {
        const img = new Image();
        img.src = "data:image/png;base64," + png;
        await img.decode();
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      }
      const a = await pixels(actual),
        b = await pixels(expected);
      const width = (canvas.width = Math.max(a.width, b.width));
      const height = (canvas.height = Math.max(a.height, b.height));
      const diff = ctx.createImageData(width, height);
      let changed = 0;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          const i = 4 * (y * a.width + x),
            j = 4 * (y * b.width + x),
            d = 4 * (y * width + x);
          const delta = (k: number) => Math.abs(a.data[i + k] - b.data[j + k]);
          if (
            x >= Math.min(a.width, b.width) ||
            y >= Math.min(a.height, b.height) ||
            Math.max(delta(0), delta(1), delta(2)) > 3
          ) {
            changed++;
            diff.data.set([239, 34, 84, 255], d);
          } else
            diff.data.set([a.data[i], a.data[i + 1], a.data[i + 2], 65], d);
        }
      ctx.putImageData(diff, 0, 0);
      return {
        changed,
        pixels: width * height,
        diff: canvas.toDataURL().split(",")[1],
      };
    },
    [actual.toString("base64"), expected.toString("base64")],
  );
  return {
    actual,
    expected,
    diff: Buffer.from(result.diff, "base64"),
    changed: result.changed,
    ratio: result.changed / result.pixels,
  };
}
