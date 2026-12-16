// Four recognition prompts per original Leeds band. This deliberately
// samples written recognition only. The gloss is a common sense, not
// a claim that there is only one correct translation in every sentence.
const bands = [
  ["時間 time", "仕事 work", "会社 company", "問題 problem"],
  ["心配 worry", "選挙 election", "被害 damage", "家庭 household"],
  ["季節 season", "挑戦 challenge", "依頼 request", "被告 defendant"],
  [
    "神社 Shinto shrine",
    "苦手 weak point",
    "確率 probability",
    "爆発 explosion",
  ],
  ["俳優 actor", "収穫 harvest", "奇跡 miracle", "背中 back of the body"],
  [
    "電池 battery",
    "絶望 despair",
    "解雇 dismissal from a job",
    "商標 trademark",
  ],
  ["苦情 complaint", "喧嘩 quarrel", "女王 queen", "道徳 morality"],
  [
    "延期 postponement",
    "管轄 jurisdiction",
    "関節 joint in the body",
    "特権 privilege",
  ],
  [
    "葛藤 inner conflict",
    "宝石 jewel",
    "口調 tone of voice",
    "集落 settlement",
  ],
  ["銀河 galaxy", "外食 dining out", "肖像 portrait", "異論 objection"],
  [
    "改札 ticket gate",
    "童話 children's story",
    "洗剤 detergent",
    "気圧 air pressure",
  ],
  ["靴下 socks", "辞職 resignation", "驚愕 astonishment", "光学 optics"],
  [
    "窃盗 theft",
    "食後 after a meal",
    "検挙 apprehension by police",
    "木製 made of wood",
  ],
  [
    "音程 musical interval",
    "陶器 pottery",
    "矢印 arrow symbol",
    "前例 precedent",
  ],
  [
    "監獄 prison",
    "断層 geological fault",
    "母語 native language",
    "版元 publisher",
  ],
];

export const prompts = bands.flatMap((rows, band) =>
  rows.map((row) => {
    const space = row.indexOf(" ");
    return { word: row.slice(0, space), gloss: row.slice(space + 1), band };
  }),
);
const byWord = new Map(prompts.map((p) => [p.word, p]));
export const placementKey = "saviJapanesePlacement";
export const lengthLimit = 12;
export type Answer = {
  word: string;
  result: "hit" | "miss" | "unknown" | "skip";
};
export type Placement = { version: 1; answers: Answer[]; at: number };

// The setup panel and reviewer can stay mounted across the same save.
// Avoid another settings request or caching results outside that account.
const listeners = new Set<(result: Placement) => void>();
export function onPlacementSaved(listener: (result: Placement) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function placementSaved(result: Placement) {
  for (const listener of listeners) listener(result);
}

export function readPlacement(value: unknown): Placement | undefined {
  const p = value as Placement | undefined;
  if (
    p?.version !== 1 ||
    !Number.isSafeInteger(p.at) ||
    p.at <= 0 ||
    !Array.isArray(p.answers) ||
    p.answers.length !== lengthLimit
  )
    return;
  const seen = new Set<string>();
  for (const answer of p.answers) {
    if (
      !answer ||
      !byWord.has(answer.word) ||
      seen.has(answer.word) ||
      !["hit", "miss", "unknown", "skip"].includes(answer.result)
    )
      return;
    seen.add(answer.word);
  }
  if (p.answers.filter((a) => a.result !== "skip").length < 6) return;
  return p;
}

// A broad prior, then a discrete posterior over 16 possible levels.
// Correct multiple choice has a 1/4 guessing floor. An explicit pass
// contributes no evidence. All coefficients are conservative heuristics.
export function estimateLevel(answers: readonly Answer[]) {
  const mass = Array.from({ length: 16 }, (_, level) => Math.pow(0.84, level));
  let attempts = 0;
  for (const a of answers) {
    const p = byWord.get(a.word);
    if (!p || a.result === "skip") continue;
    attempts++;
    for (let k = 0; k < mass.length; k++) {
      const familiar = recognition(k, p.band);
      const success = 0.25 + 0.75 * familiar;
      mass[k] *=
        a.result === "hit"
          ? success
          : a.result === "miss"
            ? 1 - success
            : 1 - familiar;
    }
  }
  const sum = mass.reduce((a, b) => a + b, 0);
  const mean = mass.reduce((n, w, i) => n + w * i, 0) / sum;
  function quantile(q: number) {
    let left = q * sum;
    return mass.findIndex((w) => (left -= w) <= 0);
  }
  return { attempts, mean, low: quantile(0.1), high: quantile(0.9) };
}

export function recognition(level: number, band: number) {
  return 0.03 + 0.94 / (1 + Math.exp((band + 0.5 - level) / 1.65));
}

export function nextPrompt(answers: readonly Answer[], random = Math.random) {
  if (answers.length >= lengthLimit) return;
  const used = new Set(answers.map((a) => a.word));
  const { mean } = estimateLevel(answers);
  const available = prompts.filter((p) => !used.has(p.word));
  const distance = (p: (typeof prompts)[number]) =>
    Math.abs(p.band + 0.5 - mean);
  const best = Math.min(...available.map(distance));
  const pool = available.filter((p) => distance(p) === best);
  const prompt = pool[Math.floor(random() * pool.length)];
  const others = available.filter((p) => p.word !== prompt.word);
  const choices = [prompt.gloss];
  while (choices.length < 4) {
    const [other] = others.splice(Math.floor(random() * others.length), 1);
    choices.push(other.gloss);
  }
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [choices[i], choices[j]] = [choices[j], choices[i]];
  }
  return { ...prompt, choices };
}
