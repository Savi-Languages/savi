import { readFileSync, readdirSync } from "node:fs";
import { isMain } from "./is-main.mjs";
import { checkSharedNotices } from "./client-notices.mjs";

const directory = new URL("../docs/mobile/licenses/", import.meta.url);
const normalize = (s) => s.replaceAll("\r\n", "\n").trim();

export function checkNotices(text) {
  const files = readdirSync(directory).filter((f) =>
    f.endsWith("-LICENSE.txt"),
  );
  if (!files.length) throw Error("Missing source licenses");
  const packaged = normalize(text);
  for (const file of files) {
    const source = normalize(readFileSync(new URL(file, directory), "utf8"));
    if (!source || !packaged.includes(file + "\n\n" + source))
      throw Error("Missing or modified mobile notice for " + file);
  }
  return files.length;
}

if (isMain(import.meta.url)) {
  const text = readFileSync(0, "utf8");
  checkSharedNotices(text);
  const count = checkNotices(text);
  console.log("Verified shared notices and", count, "mobile notices");
}
