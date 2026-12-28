// Build `crates/savi-cloud/data/supersense-<lang>.tsv` — lemma → WordNet
// supersense — by joining an Open Multilingual Wordnet language's lemmas
// against English WordNet's lexicographer-file assignments.
//
// Run OFFLINE and commit the output. The two inputs are ~16 MB of raw
// database that has no business in the repo, and the join never changes
// unless the inputs do.
//
//   node scripts/data/build-supersenses.mjs <wn30-dict-dir> <wn-data-spa.tab>
//   node scripts/data/build-supersenses.mjs <wn30-dict-dir> <wn-data-fra.tab>
//
// The language is derived from the `.tab` filename's ISO 639-3 code, which is
// also the prefix OMW writes on every field (`spa:lemma`, `fra:lemma`) — so
// one argument fixes both the field filter and the output path, and they can
// never disagree.
//
// ⚠️ WordNet 3.0, not 3.1. OMW's data keys on 3.0 synset offsets, and 3.1
// renumbered them — mixing the two produces confident, wrong supersenses
// rather than an error.

import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";

/** WordNet's 45 lexicographer files. Index = `lex_filenum` in data.*, which is
 *  what a "supersense" actually is. */
const LEXNAMES = [
  "adj.all",
  "adj.pert",
  "adv.all",
  "noun.Tops",
  "noun.act",
  "noun.animal",
  "noun.artifact",
  "noun.attribute",
  "noun.body",
  "noun.cognition",
  "noun.communication",
  "noun.event",
  "noun.feeling",
  "noun.food",
  "noun.group",
  "noun.location",
  "noun.motive",
  "noun.object",
  "noun.person",
  "noun.phenomenon",
  "noun.plant",
  "noun.possession",
  "noun.process",
  "noun.quantity",
  "noun.relation",
  "noun.shape",
  "noun.state",
  "noun.substance",
  "noun.time",
  "verb.body",
  "verb.change",
  "verb.cognition",
  "verb.communication",
  "verb.competition",
  "verb.consumption",
  "verb.contact",
  "verb.creation",
  "verb.emotion",
  "verb.motion",
  "verb.perception",
  "verb.possession",
  "verb.social",
  "verb.stative",
  "verb.weather",
  "adj.ppl",
];

const POS_FILES = {
  n: "data.noun",
  v: "data.verb",
  a: "data.adj",
  r: "data.adv",
};

/** `<offset>-<pos>` → supersense, read from each data file's `lex_filenum`. */
async function readLexFileNums(dictDir) {
  const map = new Map();
  for (const [pos, file] of Object.entries(POS_FILES)) {
    const rl = createInterface({
      input: createReadStream(path.join(dictDir, file)),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (line.startsWith("  ")) continue; // licence header
      const [offset, lexnum] = line.split(" ", 2);
      if (!/^\d{8}$/.test(offset)) continue;
      const name = LEXNAMES[Number(lexnum)];
      if (!name) continue;
      // Satellite adjectives ('s') live in the same file as head adjectives.
      map.set(`${offset}-${pos}`, name);
      if (pos === "a") map.set(`${offset}-s`, name);
    }
  }
  return map;
}

/** OMW files are named by ISO 639-3; Savi keys languages by BCP-47 primary
 *  subtag. Only languages we actually ship are listed — an unknown code should
 *  stop the build rather than silently write a file nothing reads. */
const OUTPUT_LANG = { spa: "es", fra: "fr", deu: "de", jpn: "ja", eng: "en" };

const [dictDir, omwTab] = process.argv.slice(2);
if (!dictDir || !omwTab) {
  console.error(
    "usage: node scripts/data/build-supersenses.mjs <wn30-dict-dir> " +
      "<wn-data-XXX.tab>",
  );
  process.exit(1);
}

const iso3 = path.basename(omwTab).match(/^wn-data-([a-z]{3})\.tab$/)?.[1];
if (!iso3) {
  console.error(
    `expected a file named wn-data-<iso639-3>.tab, got ` +
      `${path.basename(omwTab)}`,
  );
  process.exit(1);
}
const outLang = OUTPUT_LANG[iso3];
if (!outLang) {
  console.error(
    `no Savi language code mapped for ISO 639-3 "${iso3}" — add one to ` +
      `OUTPUT_LANG`,
  );
  process.exit(1);
}
const lemmaField = `${iso3}:lemma`;
const outPath = `crates/savi-cloud/data/supersense-${outLang}.tsv`;

const lexOf = await readLexFileNums(dictDir);
console.error(`synsets with a supersense: ${lexOf.size}`);

// A lemma can belong to several synsets. Count them and keep the most common
// supersense: with no sentence to disambiguate, the majority sense is the best
// single answer, and the chart wants a clean partition rather than a lemma
// smeared across five domains.
const counts = new Map();
let unmatched = 0;
const raw = await readFile(omwTab, "utf8");
for (const line of raw.split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const [synset, field, lemma] = line.split("\t");
  if (field !== lemmaField || !lemma) continue;
  const sense = lexOf.get(synset);
  if (!sense) {
    unmatched++;
    continue;
  }
  // OMW writes multiword lemmas with underscores; Savi's analyzer only ever
  // produces single tokens, so they could never match and are dropped.
  if (lemma.includes("_") || lemma.includes(" ")) continue;
  // The dump also carries symbols and bare numerals as "lemmas" ("!", "0").
  // Nothing the analyzer emits could match them, and they'd inflate the file.
  if (!/^\p{L}[\p{L}\p{M}'’-]*$/u.test(lemma) || lemma.length < 2) continue;
  const key = lemma.toLowerCase();
  let bySense = counts.get(key);
  if (!bySense) counts.set(key, (bySense = new Map()));
  bySense.set(sense, (bySense.get(sense) ?? 0) + 1);
}

const rows = [];
for (const [lemma, bySense] of counts) {
  let best = null;
  let bestN = 0;
  for (const [sense, n] of bySense) {
    // Ties break on the supersense name so the output is reproducible.
    if (n > bestN || (n === bestN && best !== null && sense < best)) {
      best = sense;
      bestN = n;
    }
  }
  rows.push(`${lemma}\t${best}`);
}
rows.sort();

if (rows.length === 0) {
  // Almost always a field-prefix mismatch (the file's own rows use a different
  // ISO code than its name), which would otherwise commit an empty map that
  // silently disables the domains chart for that language.
  console.error(
    `no rows matched "${lemmaField}" in ${path.basename(omwTab)} — refusing ` +
      `to write`,
  );
  process.exit(1);
}
await writeFile(outPath, rows.join("\n") + "\n");
console.error(
  `${outPath}: lemmas: ${rows.length}, synsets with no supersense: ` +
    `${unmatched}`,
);
