import type { ScreenData } from "../../coast/studio/model";
import { CoastJacket } from "../library/CoastJacket";
import BookCover from "../BookCover";

// Use the same poster resolver as the library. A text-only book instead
// gets a typeset jacket, stable across visits and independent of its rank.
export function HomeCover({ entry }: { entry: ScreenData["next"][number] }) {
  if (entry.cover) return entry.cover;
  if (entry.source) return <BookCover {...entry} />;
  return <CoastJacket title={entry.title} />;
}
