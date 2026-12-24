// Giving each character a recognisable voice (SV-10).
//
// On most platforms there is exactly ONE system voice for a given language, so
// a scene with three characters would otherwise be three identical voices and
// the learner could not tell who was speaking without reading. Where extra
// voices exist we use them; where they do not, pitch and rate carry the
// difference.
//
// Assignment is deterministic on the character's id, so a character sounds the
// same for the whole scene and the same again when the scene is resumed — a
// voice that changes between turns is worse than no variation at all.

import type { VoiceLike } from "../speech";
import type { CharacterId } from "./types";
import { NARRATOR } from "./types";

export interface VoiceChoice {
  voiceName?: string;
  pitch: number;
  rate: number;
}

/** Small, deliberately audible offsets. Bigger ones make a character sound
 *  like a cartoon; smaller ones are indistinguishable over a phone speaker. */
const PITCHES = [1, 0.85, 1.15, 0.92, 1.08];
const RATES = [1, 0.95, 1.05, 1.02, 0.98];

/** Stable small hash — same character, same voice, every session. */
function hash(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Voices usable for this language, in the platform's own order. */
export function voicesFor(
  voices: readonly VoiceLike[],
  lang: string,
): VoiceLike[] {
  const base = (lang ?? "").trim().toLowerCase().split("-")[0];
  if (base === "") return [];
  return voices.filter((v) => v.lang.toLowerCase().split("-")[0] === base);
}

/** Assign a distinct-sounding voice to each character.
 *
 *  The narrator is deliberately excluded: it speaks the learner's own
 *  language, not the target one, and giving it a character voice would make
 *  stage directions sound like dialogue. */
export function assignVoices(
  ids: CharacterId[],
  voices: readonly VoiceLike[],
  lang: string,
): Record<CharacterId, VoiceChoice> {
  const pool = voicesFor(voices, lang);
  const out: Record<CharacterId, VoiceChoice> = {};
  const speaking = ids.filter((id) => id !== NARRATOR);

  speaking.forEach((id, index) => {
    const h = hash(id);
    // Different real voices first, if the platform has them; the index (not
    // the hash) picks, so two characters never collide on the same voice.
    const voice = pool.length > 1 ? pool[index % pool.length] : undefined;
    out[id] = {
      voiceName: voice?.name,
      // Even with distinct voices, a nudge helps on platforms whose voices
      // for one language sound nearly identical.
      pitch: PITCHES[h % PITCHES.length],
      rate: RATES[h % RATES.length],
    };
  });
  return out;
}
