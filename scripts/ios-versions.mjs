export function iosVersions(version) {
  const marketing = version.split("-")[0];
  const [major, minor, patch] = marketing.split(".").map(Number);
  return {
    MARKETING_VERSION: marketing,
    CURRENT_PROJECT_VERSION: String(major * 1_000_000 + minor * 1000 + patch),
  };
}

export function iosMismatches(project, version) {
  const errors = [];
  const blocks = project.matchAll(
    /buildSettings = \{([^{}]*)\};\s*name = (Debug|Release);/g,
  );
  const app = new Map();
  for (const [, settings, name] of blocks) {
    if (settings.includes("INFOPLIST_FILE = App/Info.plist;")) {
      app.set(name, settings);
    }
  }
  for (const name of ["Debug", "Release"]) {
    const settings = app.get(name) ?? "";
    for (const [key, want] of Object.entries(iosVersions(version))) {
      const pattern = new RegExp(`^\\s*${key} = ([^;]+);`, "gm");
      const values = Array.from(settings.matchAll(pattern), (m) => m[1]);
      if (values.length !== 1 || values[0] !== want) {
        const actual = values.join(", ") || "absent";
        errors.push(`${name} ${key} has ${actual}, want ${want}`);
      }
    }
  }
  return errors;
}
