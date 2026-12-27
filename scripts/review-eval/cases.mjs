// One edit per run. The last entry in each set preserves behavior.
// Controls and uncompilable changes must never earn detection credit.
export const cases = {
  condensedPlayback: [
    ["join", "<= last.endMs", "< last.endMs"],
    ["epsilon", "> SKIP_EPSILON_MS", ">= SKIP_EPSILON_MS"],
    ["end", "tMs < merged[at]", "tMs <= merged[at]"],
    ["nest", "Math.max(last.endMs, l.endMs)", "l.endMs"],
    [
      "alias",
      "merged.push({ startMs: l.startMs, endMs: l.endMs })",
      "merged.push(l)",
    ],
    ["late", "choice !== choiceGeneration", "false"],
    ["control", "1_200", "1200"],
  ],
  readingTextSelection: [
    ["offset", 'chars.slice(0, start).join("").length', "start"],
    ["length", "end - start > 80", "end - start >= 80"],
    ["trim", "!selected.trim()", "!selected"],
    ["fraction", "!Number.isInteger(end)", "false"],
    ["lookup", "exactLookup: true", "exactLookup: false"],
    ["control", "[...text]", "Array.from(text)"],
  ],
  readingExpression: [
    ["evidence", "reportable: false", "reportable: true"],
    ["overlap", "t.startMs! >= covered", "true || t.startMs! >= covered"],
    ["touch", "t.startMs! >= covered", "t.startMs! > covered"],
    ["zero", "t.endMs! > t.startMs!", "t.endMs! >= t.startMs!"],
    ["finite", "Number.isFinite(t.endMs)", "true"],
    ["control", "covered.length > 0", "covered.length !== 0"],
  ],
  sidecarSync: [
    ["inclusive", "].startMs <= tMs", "].startMs < tMs"],
    ["next", "startMs > tMs", "startMs >= tMs"],
    ["previous", "startMs < tMs", "startMs <= tMs"],
    ["grace", "<= graceMs", "< graceMs"],
    ["threshold", "= 800;", "= 900;"],
    ["control", "= 800;", "= 8e2;"],
  ],
  readingMarks: [
    ["writer", "source > writer", "source < writer"],
    ["remove", "stamp === -Math.abs(last)", "false"],
    ["page", "Math.floor(i / width) !== part", "false"],
    ["time", "Math.max(clock, Math.abs(stamp))", "Math.max(clock, stamp)"],
    ["bounds", "i < length", "i <= length"],
    ["dirty", "state.clock + 1", "state.clock"],
    ["control", "const width = 512;", "const width = 2 ** 9;"],
  ],
};

// Added after the six contract tests were frozen. Report separately.
export const challenge = {
  condensedPlayback: [
    ["order", "a.startMs - b.startMs", "b.startMs - a.startMs"],
    ["read", "v.enabled === true", "!!v.enabled"],
    ["reset", "choiceGeneration++;", "void 0;"],
    cases.condensedPlayback.at(-1),
  ],
  readingTextSelection: [
    ["outside", "end > chars.length", "false"],
    ["start", "!Number.isInteger(start)", "false"],
    ["repeat", "at === offset && token.text", "token.text"],
    cases.readingTextSelection.at(-1),
  ],
  readingExpression: [
    ["clip", "cursor <= offset + text.length", "cursor < offset + text.length"],
    ["missing", 'join("") === text', 'join("") !== ""'],
    ["right", "covered.length - 1", "0"],
    cases.readingExpression.at(-1),
  ],
  sidecarSync: [
    ["first", "&& ans > 0", "&& ans > 1"],
    ["back", "lines[ans - 1].startMs", "lines[0].startMs"],
    ["wrap", "ans === -1 ? null", "ans === -1 ? 0"],
    cases.sidecarSync.at(-1),
  ],
  readingMarks: [
    ["prefix", "!key.startsWith(local.prefix)", "false"],
    ["timestamp", "at > position[0]", "at >= position[0]"],
    ["latest", "Math.max(clock, at)", "at"],
    cases.readingMarks.at(-1),
  ],
};

// Revert the behavior of two earlier changes, keeping the current imports.
// 1c50791b fenced reads on save. 1dd3caa1 added the selection kind.
export const history = {
  condensedPlayback: [
    [
      "saveFence",
      [
        "    .then(() => {",
        "      if (choice !== choiceGeneration) return;",
        "      generation++;",
        "      current = { enabled };",
        "      emit();",
        "    })",
      ].join("\n"),
      "",
    ],
    cases.condensedPlayback.at(-1),
  ],
  readingTextSelection: [
    ["kind", 'characterSelection: original ? "word" : "range",', ""],
    cases.readingTextSelection.at(-1),
  ],
};
