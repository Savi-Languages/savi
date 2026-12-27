// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { blocksPlayerShortcut } from "./PlayerView";

describe("player keyboard shortcut target guard", () => {
  it(
    "keeps arrows and Space active after ordinary player buttons are " +
      "clicked",
    () => {
      const button = document.createElement("button");
      expect(blocksPlayerShortcut(button)).toBe(false);
    },
  );

  it("does not trigger playback shortcuts from the word study dialog", () => {
    const dialog = document.createElement("dialog");
    const button = document.createElement("button");
    dialog.append(button);
    expect(blocksPlayerShortcut(button)).toBe(true);
  });

  it("leaves sleep-timer controls and text entry elements alone", () => {
    const timer = document.createElement("div");
    timer.className = "sleep-timer";
    const timerButton = document.createElement("button");
    timer.append(timerButton);
    expect(blocksPlayerShortcut(timerButton)).toBe(true);
    expect(blocksPlayerShortcut(document.createElement("input"))).toBe(true);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    expect(blocksPlayerShortcut(editable)).toBe(true);
  });
});
