import { cloneElement } from "react";
import { statusAndNavigation } from "./glyphs/statusAndNavigation";
import { studyAndPlayback } from "./glyphs/studyAndPlayback";
import { scenes } from "./glyphs/scenes";

const art = {
  ...statusAndNavigation,
  ...studyAndPlayback,
  ...scenes,
};
// Variants share the original paths and change only the crop or dimensions.
const drawings = {
  ...art,
  StreakArt: cloneElement(art.Harbor, {
    preserveAspectRatio: "xMidYMin slice",
  }),
  RecordCover: cloneElement(art.Harbor, {
    preserveAspectRatio: "xMaxYMid slice",
  }),
  Chevron: cloneElement(art.ArrowRight, { width: "16", height: "16" }),
  Review: cloneElement(art.Deck, { width: "21", height: "21" }),
  Import: cloneElement(art.Add, { width: "21", height: "21" }),
  Search: cloneElement(art.Find, { width: "19", height: "19" }),
  Step: cloneElement(art.ArrowRight, { width: "18", height: "18" }),
  Options: cloneElement(art.Settings, { width: "21", height: "21" }),
  Play: cloneElement(art.LinePlay, { width: "20", height: "20" }),
  Close: cloneElement(art.Clear, { width: "21", height: "21" }),
  Details: cloneElement(art.Read, { width: "19", height: "19" }),
  Check: cloneElement(art.Finish, { width: "16", height: "16" }),
  Expand: cloneElement(art.Down, { width: "16", height: "16" }),
};
export function Glyph({ name }: { name: keyof typeof drawings }) {
  return drawings[name];
}
