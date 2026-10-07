import { describe, expect, it } from "vitest";
import { showGroups } from "./episodeDisplay";
describe("restored episode grouping", () => {
  it("groups a flat restored recording with the same named show", () => {
    const a = { id: "netflix:81704797", show: "Trillion Game" };
    const b = { id: "Trillion Game/S01E02", show: "Trillion Game" };
    const groups = showGroups([a, b]);
    expect(groups.keyFor(a)).toBe(groups.keyFor(b));
    expect(groups.options).toEqual([["Trillion Game", "Trillion Game"]]);
  });
  it(
    "does not guess between two catalog " + "shows with the same display name",
    () => {
      const legacy = { id: "restored", show: "Erased" };
      const a = { id: "Erased anime/1", show: "Erased", showId: "anime" };
      const b = { id: "Erased live/1", show: "Erased", showId: "live" };
      const groups = showGroups([legacy, a, b]);
      expect(groups.keyFor(legacy)).not.toBe(groups.keyFor(a));
      expect(groups.keyFor(legacy)).not.toBe(groups.keyFor(b));
    },
  );
});
