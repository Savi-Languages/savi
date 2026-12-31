// These are the literal declarations in SAVI's native projects. Keep the
// offsets so version:set can change only the same fields version:check saw.
function maskComments(text) {
  const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\/.*|\/\*[\s\S]*?\*\//g;
  return text.replace(tokens, (token) =>
    token.startsWith("/") ? token.replace(/[^\r\n]/g, " ") : token,
  );
}

function nativeBuildNumber(version) {
  const [major, minor, patch] = version.split("-")[0].split(".").map(Number);
  return String(major * 1_000_000 + minor * 1000 + patch);
}

function patch(text, entries) {
  const errors = [];
  const edits = [];
  for (const { label, matches, expected } of entries) {
    if (matches.length !== 1) {
      throw new Error(label + " must be declared exactly once");
    }
    const [{ value, range }] = matches;
    if (value === expected) continue;
    errors.push(label + " has " + value + ", want " + expected);
    const [start, end] = range;
    edits.push({ start, end, expected });
  }
  for (const { start, end, expected } of edits.sort(
    (a, b) => b.start - a.start,
  )) {
    text = text.slice(0, start) + expected + text.slice(end);
  }
  return { text, errors };
}

// Each target has Debug and Release configurations. Extension targets
// store everything on one line, so match assignments between semicolons.
export function iosVersions(project, version) {
  const src = maskComments(project);
  const conditionalVersion = new RegExp(
    String.raw`(?:^|[;{])\s*"?((?:MARKETING_VERSION|CURRENT_PROJECT_VERSION)` +
      String.raw`(?:\[[^\]\r\n]+\])+)"?\s*=`,
  );
  const override = src.match(conditionalVersion);
  if (override) {
    throw new Error("iOS version override is unsupported: " + override[1]);
  }
  const targets = [...src.matchAll(/isa = PBXNativeTarget;([^{}]*)\}/g)];
  const config = new RegExp(
    "(\\w+)\\s*=\\s*\\{\\s*isa = XCBuildConfiguration;[^{}]*" +
      "buildSettings\\s*=\\s*\\{([^{}]*)\\};\\s*name = (\\w+);",
    "gd",
  );
  const blocks = [...src.matchAll(config)];
  const listPattern = new RegExp(
    "(\\w+)\\s*=\\s*\\{\\s*isa = XCConfigurationList;" +
      "\\s*buildConfigurations = \\(([^)]*)\\)",
    "g",
  );
  const lists = [...src.matchAll(listPattern)];
  const entries = [];
  for (const target of ["App", "Broadcast", "Share"]) {
    const name = target === "App" ? target : "Savi" + target;
    const found = targets.filter(([, body]) =>
      body.includes("name = " + name + ";"),
    );
    const list = found[0]?.[1].match(/buildConfigurationList = (\w+)/)?.[1];
    const members = lists.filter(([, id]) => id === list);
    if (found.length !== 1 || members.length !== 1) {
      throw new Error(target + " needs one configuration list");
    }
    const ids = members[0][2].match(/\w+/g) ?? [];
    for (const variant of ["Debug", "Release"]) {
      const label = target + " " + variant;
      const linked = blocks.filter(
        ([, id, , kind]) => ids.includes(id) && kind === variant,
      );
      const plist = /(?:^|;)\s*INFOPLIST_FILE\s*=\s*"?([^";]+)"?;/;
      if (
        linked.length !== 1 ||
        linked[0][2].match(plist)?.[1] !== target + "/Info.plist"
      )
        throw new Error(label + " configuration is missing or ambiguous");
      const [start, end] = linked[0].indices[2];
      for (const [key, expected] of [
        ["MARKETING_VERSION", version],
        ["CURRENT_PROJECT_VERSION", nativeBuildNumber(version)],
      ]) {
        const field = new RegExp(
          "(?:^|;)\\s*" + key + "\\s*=\\s*([^;\\s]+)\\s*(?=;)",
          "gd",
        );
        const matches = [...src.matchAll(field)].filter(
          (m) => m.indices[1][0] >= start && m.indices[1][1] <= end,
        );
        entries.push({
          label: label + " " + key,
          matches: matches.map((m) => ({ value: m[1], range: m.indices[1] })),
          expected,
        });
      }
    }
  }
  return patch(project, entries);
}

// Manage the literal defaultConfig declarations. Flavor and output overrides
// could replace those values in the APK, so reject them before editing.
function gradleFields(src) {
  const stack = [];
  const fields = { versionName: [], versionCode: [] };
  const property = String.raw`version(?:Code|Name)(?:Override|Suffix)?`;
  const quotedProperty = String.raw`\.\s*(?:"${property}"|'${property}')`;
  const setter = String.raw`setVersion(?:Code|Name)(?:Override|Suffix)?`;
  const write =
    String.raw`\s*(?:[+*/%\-]?=(?![=~])|\(|` +
    String.raw`\.\s*(?:set|value|convention|unset)\s*\()`;
  const command = String.raw`(?<=^|[;{}])[ \t]*(?:${property}|${setter})\b`;
  const tokens = new RegExp(
    String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(\w+)?\s*\{|}|` +
      String.raw`^[ \t]*(versionCode|versionName)[ \t]+(.+?)[ \t]*;?[ \t]*$|` +
      String.raw`(?<override>(?:\b(?:${property}|${setter})\b|` +
      String.raw`${quotedProperty})(?=${write})|${command}(?=[ \t]+[\w"']))`,
    "gmd",
  );
  for (const m of src.matchAll(tokens)) {
    const override = m.groups.override?.trim();
    if (override) {
      throw new Error("Unsupported Android version setting: " + override);
    }
    if (m[2]) {
      if (stack.join(".") !== "android.defaultConfig") {
        throw new Error("Unsupported Android version setting: " + m[2]);
      }
      const literal = m[2] === "versionCode" ? /^\d+$/ : /^"[\d.]+[-\w.]*"$/;
      if (!literal.test(m[3])) throw new Error(m[2] + " must be a literal");
      fields[m[2]].push({ value: m[3], range: m.indices[3] });
    } else if (m[0] === "}") stack.pop();
    else if (m[0].endsWith("{")) stack.push(m[1]);
  }
  return fields;
}

export function androidVersions(gradle, version) {
  const { versionCode, versionName } = gradleFields(maskComments(gradle));
  return patch(gradle, [
    {
      label: "Android versionCode",
      matches: versionCode,
      expected: nativeBuildNumber(version),
    },
    {
      label: "Android versionName",
      matches: versionName,
      expected: '"' + version + '"',
    },
  ]);
}
