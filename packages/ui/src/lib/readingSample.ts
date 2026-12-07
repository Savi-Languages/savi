import type { ReadingDocument } from "./reading";
export const READING_SAMPLE_ID = "1049364a-850a-4518-992c-8a1cacff45a8";
/**
 * Original Savi example. Importing it is presentation state, never learning
 * evidence.
 */
export function readingSample(): ReadingDocument {
  return {
    id: READING_SAMPLE_ID,
    title: "雨の日の手紙",
    author: "Savi · Original short story",
    lang: "ja",
    chapters: [
      { title: "一 · 小さな封筒", sentence: 0 },
      { title: "二 · 駅までの道", sentence: 4 },
      { title: "三 · 新しい朝", sentence: 8 },
    ],
    sentences: [
      "朝から雨が降っていた。",
      "花は机の上に小さな封筒を見つけた。",
      "「駅の前で待っています」と書いてあった。",
      "名前はなかったが、花はその字を知っていた。",
      "花は青い傘を持って、外に出た。",
      "いつもの道が、今日は少し長く感じられた。",
      "橋の上で、雨の音をしばらく聞いた。",
      "駅に着くと、古い友達が笑って手を振った。",
      "二人は駅の小さな店でお茶を飲んだ。",
      "話したいことは、まだたくさんあった。",
      "窓の外では、雨が静かに止んでいた。",
      "花は封筒を大切にかばんへしまった。",
    ].map((text) => ({ text })),
  };
}
