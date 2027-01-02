import type { ReviewQaFixture } from "./reviewFixture";

export function playerLines(
  fixture: ReviewQaFixture,
  params: URLSearchParams,
  timer: boolean,
  passages = false,
) {
  const { line, flashcardLibrary, flashcardCue } = fixture;
  if (fixture.winterCard)
    return [
      {
        index: 0,
        startMs: 1000,
        endMs: 9500,
        sourceStartMs: 852000,
        text: line,
      },
    ];
  if (passages)
    return [
      {
        index: 0,
        startMs: 0,
        endMs: 5000,
        sourceStartMs: 852000,
        text: line,
      },
      ...(params.has("cueEffects")
        ? [
            {
              index: 2,
              startMs: 5200,
              endMs: 7200,
              sourceStartMs: 857200,
              text: "（エンジン音）",
            },
          ]
        : []),
      ...(params.has("cueGaps")
        ? [
            {
              index: 1,
              startMs: 8400,
              endMs: 11000,
              sourceStartMs: 860400,
              text: "本当ですか？",
            },
          ]
        : []),
      ...(params.has("grouped")
        ? [
            {
              index: 1,
              startMs: 5100,
              endMs: 7000,
              sourceStartMs: 857100,
              text: "本当ですか？",
            },
          ]
        : []),
      ...(params.has("longPlayer")
        ? Array.from({ length: 900 }, (_, n) => ({
            index: 10 + n,
            startMs: 16000 + 4000 * n,
            endMs: 19000 + 4000 * n,
            sourceStartMs: 868000 + 4000 * n,
            text: `第${n + 1}節。弁護士の信用と秩序を守ります。`,
          }))
        : []),
    ];
  return [
    {
      index: 0,
      startMs: 0,
      endMs: 600,
      sourceStartMs: 852000,
      text: "弁護士の信用と秩序を",
    },
    timer
      ? {
          index: 1,
          startMs: 8000,
          endMs: 13000,
          sourceStartMs: 860000,
          text: "次の行です。",
        }
      : {
          index: 1,
          startMs: 600,
          endMs: params.has("boundaryCue") ? 3200 : 1200,
          sourceStartMs: 852600,
          text: "著しく低下させたんだぞ。",
        },
  ];
}
