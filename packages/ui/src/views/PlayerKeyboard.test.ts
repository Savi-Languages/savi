// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { blocksPlayerShortcut } from "./PlayerView";

describe("player keyboard shortcuts", () => {
  it("keeps ordinary player buttons eligible for Space", () => {
    const button = document.createElement("button");
    expect(blocksPlayerShortcut(button)).toBe(false);
  });

  it("does not trigger playback shortcuts from the word study dialog", () => {
    const dialog = document.createElement("dialog");
    const button = document.createElement("button");
    dialog.append(button);
    expect(blocksPlayerShortcut(button)).toBe(true);
  });

  it("does not hijack keys inside the sleep timer or editors", () => {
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
