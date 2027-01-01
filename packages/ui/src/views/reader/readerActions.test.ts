import { expect, it } from "vitest";
import { linkedPassage } from "./readerActions";

const link = { index: 1, text: "Cat", listen: false, timing: {} };
const reading = {
  listen: false,
  waiting: false,
  playing: false,
  location: 1,
};

it("shows only the validated occurrence, including an untimed line", () => {
  const line = { text: "Cat" };
  expect(linkedPassage(link, line, reading)).toBe(1);
  expect(
    linkedPassage(link, line, { ...reading, location: 2 }),
  ).toBeUndefined();
  expect(linkedPassage(undefined, line, reading)).toBeUndefined();
  expect(linkedPassage(link, undefined, reading)).toBeUndefined();
  expect(linkedPassage(link, { text: "Dog" }, reading)).toBeUndefined();
  expect(linkedPassage(link, { ...line, startMs: 3 }, reading)).toBeUndefined();
});

it("gives playback priority over the linked reading position", () => {
  for (const key of ["playing", "waiting", "listen"] as const) {
    expect(
      linkedPassage(link, { text: "Cat" }, { ...reading, [key]: true }),
    ).toBeUndefined();
  }
});
