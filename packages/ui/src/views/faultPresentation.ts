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

/**
 * One full stop at the end, never two.
 *
 * It does NOT case-fix. Every summary in `FAULT_SUMMARIES` is written as a
 * sentence, capital and all, because several of them are two sentences and a
 * function that only ever touches the first character cannot make
 * "every key is out of credit. Top one up" read right. "FAULT_SUMMARIES, as
 * copy" in saviError.test.ts holds the dictionary to that.
 */
function sentence(s: string): string {
  const t = s.trim().replace(/\.+$/, "");
  return t === "" ? "" : `${t}.`;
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
 *
 * Joined with a COLON, never a dash. House style is that no error message
 * contains an em dash, and this is the one place a dash could appear in a
 * message nobody wrote by hand: the two halves are assembled here, so a
 * dictionary swept clean would have grown one back on every two-layer fault.
 * "FAULT_SUMMARIES, as copy" in saviError.test.ts holds the whole set to it.
 */
export function faultHeadline(f: SaviError): string {
  const root = rootFault(f);
  if (root === f || root.summary === f.summary) return sentence(f.summary);
  return `${sentence(f.summary).replace(/\.$/, "")}: ${root.summary}.`;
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
