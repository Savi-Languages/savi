// The glossing port.
//
// `POST /v2/gloss` does three jobs for a scene at once — the tap-to-gloss
// labels, the unknown-word ratio that drives difficulty steering, and which
// target lemmas actually surfaced (it lemmatizes, so a conjugation the client
// could never match resolves correctly). One call per NPC line, off the cached
// projection, and off the critical path: the beat renders first.

import type { ApiClient } from "../api";
import type { GlossResponse } from "../types";

export interface GlossRequest {
  lang: string;
  glossLang: string;
  line: string;
  /** The surfaces to decide, in display order. */
  words: string[];
}

export interface GlossPort {
  line(req: GlossRequest): Promise<GlossResponse>;
}

export function cloudGloss(client: ApiClient): GlossPort {
  return { line: (req) => client.gloss(req) };
}

/** Split a line into the surfaces worth deciding.
 *
 *  Punctuation goes; everything else is sent. Proper-noun detection stays
 *  client-side in the extension because only it knows where a sentence
 *  started — here a line is short and self-contained, so we send the lot and
 *  let the server's analyzer answer `untokenized` for anything it cannot
 *  place. Cheaper than being clever and wrong about names. */
export function wordsOf(line: string): string[] {
  return line
    .split(/[^\p{L}\p{N}'’-]+/u)
    .map((w) => w.replace(/^['’-]+|['’-]+$/gu, ""))
    .filter((w) => w.length > 0);
}
