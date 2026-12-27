import {
  validateReadingDocument,
  type ReadingSentence,
} from "../../../packages/ui/src/lib/reading";
/**
 * Match the desktop's annotation policy: these are model commentary, not
 * speech.
 */
export function cleanTranscript(text: string): string {
  let depth = 0,
    out = "";
  for (const ch of text) {
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (!depth && !/[♪♫♬♩]/u.test(ch)) out += ch;
  }
  return out.replace(/\s+/gu, " ").trim();
}
export function prepareSamples(
  channels: Float32Array[],
  rate: number,
): Float32Array {
  const length = channels[0]?.length ?? 0;
  if (rate !== 16000 || !length || channels.some((c) => c.length !== length))
    throw Error("Cannot decode this audio. Try WAV, MP3 or M4A.");
  if (length > 16000 * 900)
    throw Error("Choose audio shorter than fifteen minutes.");
  const mono = new Float32Array(length);
  let energy = 0;
  for (let i = 0; i < length; i++) {
    for (const channel of channels) mono[i] += channel[i] / channels.length;
    if (!Number.isFinite(mono[i]))
      throw Error("The audio contains invalid samples.");
    energy += mono[i] * mono[i];
  }
  if (Math.sqrt(energy / length) < 0.0001)
    throw Error("No audible speech found. Choose a recording with speech.");
  return mono;
}
export interface NativeSegment {
  text: string;
  startMs: number;
  endMs: number;
}
export function transcriptDocument(
  segments: NativeSegment[],
  filename: string,
  lang: string,
  durationMs: number,
) {
  const sentences: ReadingSentence[] = [];
  for (const s of segments) {
    const text = cleanTranscript(s.text),
      startMs = Math.max(0, Math.round(s.startMs)),
      endMs = Math.min(Math.round(durationMs), Math.round(s.endMs));
    if (
      !text ||
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      endMs <= startMs ||
      startMs < (sentences.at(-1)?.endMs ?? 0)
    )
      continue;
    sentences.push({ text, startMs, endMs });
  }
  if (!sentences.length)
    throw Error(
      "No speech was recognized. Try a clearer recording or import a " +
        "corrected transcript.",
    );
  return validateReadingDocument({
    id: crypto.randomUUID(),
    title: filename.replace(/\.[^.]+$/, ""),
    author: "",
    lang,
    sentences,
  });
}
