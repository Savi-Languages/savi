// The word buttons render before status evidence arrives. Accept both
// representations without resolving a different word or reading.
const status =
  "(?:, (?:known|learning|seen before|" +
  "new to your recorded history|unassessed))?";

function lookup(word: string, reading: string, optional = false) {
  const ruby = " [(]" + reading + "[)]";
  const pronunciation = optional ? "(?:" + ruby + ")?" : ruby;
  return {
    name: new RegExp("^" + word + pronunciation + status + ": look up$"),
  };
}

export const rainLookup = lookup("雨", "あめ");
export const rainInPassage = lookup("雨", "あめ", true);
export const catLookup = lookup("猫", "ねこ");
export const roofLookup = lookup("屋根", "やね");
