// How a fault reads on screen.
//
// The brief: the UI chooses how much to show, and the whole thing is always
// available on demand. So the default is one sentence anyone can act on, and
// everything else — component, code, facts, the chain, every `detail` — sits
// behind a disclosure and a copy button.
//
// The headline names the DEEPEST cause, not the outermost one. "The scene
// could not be planned" only repeats what the learner just watched fail;
// "every AI provider refused or failed" is the half that says where to look.

import type { SaviError } from "../lib/saviError";

/** Sentence case, one full stop, no double punctuation. */
function sentence(s: string): string {
  const t = s.trim().replace(/\.+$/, "");
  return t === "" ? "" : `${t[0].toUpperCase()}${t.slice(1)}.`;
}

/** The deepest fault in the chain — the one that actually failed. */
export function rootFault(f: SaviError): SaviError {
  const chain = f.chain();
  return chain[chain.length - 1];
}

/**
 * One line for the learner: what failed, and why.
 *
 * Both halves when they differ, because the outer one names the thing they
 * were doing and the inner one names the thing that broke. Just the one when
 * they would say the same thing twice.
 */
export function faultHeadline(f: SaviError): string {
  const root = rootFault(f);
  if (root === f || root.summary === f.summary) return sentence(f.summary);
  return `${sentence(f.summary).replace(/\.$/, "")} — ${root.summary}.`;
}

/** `component/code` of the deepest cause — the pair to quote in a bug report
 *  or to search the codebase for. */
export function faultTag(f: SaviError): string {
  const root = rootFault(f);
  return `${root.component}/${root.code}`;
}

/** Is there anything behind the disclosure worth opening? */
export function hasDetail(f: SaviError): boolean {
  return f.chain().some((x) => !!x.detail || !!x.facts || x !== f);
}
