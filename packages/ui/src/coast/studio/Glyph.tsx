import { cloneElement } from "react";
import { statusAndNavigation } from "./glyphs/statusAndNavigation";
import { studyAndPlayback } from "./glyphs/studyAndPlayback";
import { scenes } from "./glyphs/scenes";
import { streak } from "./glyphs/streak";

const art = {
  ...statusAndNavigation,
  ...studyAndPlayback,
  ...scenes,
  ...streak,
};
// Each size keeps its original name and dimensions but uses the same paths.
const drawings = {
  ...art,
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
const recordCover = cloneElement(drawings.Harbor, {
  preserveAspectRatio: "xMaxYMid slice",
});
export function Glyph({
  name,
}: {
  name: keyof typeof drawings | "RecordCover";
}) {
  if (name === "RecordCover") return recordCover;
  return drawings[name];
}
