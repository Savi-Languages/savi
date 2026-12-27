// The one way a failure appears on screen.
//
// One sentence by default — what you were doing, and what actually broke.
// Everything else is one click away and never more than that: the component,
// the code, the facts, every layer of the chain, every `detail`, and a button
// that puts the lot on the clipboard for a bug report.
//
// A `<details>` rather than a modal (house rule) and rather than a hover card:
// the detail is often twenty lines of provider output, hover cannot hold that,
// and a learner on a touch screen has no hover at all.

import { useState } from "react";
import type { SaviError } from "../lib/saviError";
import { faultHeadline, faultTag, hasDetail } from "./faultPresentation";

export default function FaultNotice({
  fault,
  /** `danger` for something that stopped the work, `muted` for something that
   *  degraded it — a failed save, a gloss outage — where the scene plays on. */
  tone = "danger",
}: {
  fault: SaviError;
  tone?: "danger" | "muted";
}) {
  const [copied, setCopied] = useState(false);
  const colour = tone === "danger" ? "text-danger" : "text-muted";

  return (
    // `alert` on the failing tone: a message that appears because something
    // broke should be announced, not waited for. A degraded-but-working
    // notice (`muted`) is not urgent and does not interrupt.
    <div
      className="flex flex-col gap-1 text-sm"
      role={tone === "danger" ? "alert" : undefined}
    >
      <p className={colour}>{faultHeadline(fault)}</p>
      {hasDetail(fault) && (
        <details className="group">
          <summary
            className={
              "cursor-pointer list-none text-xs text-muted transition-colors " +
              "hover:text-accent " +
              // A finger needs 44px; a pointer gets the compact line.
              "pointer-coarse:flex pointer-coarse:min-h-11 " +
              "pointer-coarse:items-center"
            }
          >
            <span className="group-open:hidden">Details</span>
            <span className="hidden group-open:inline">Hide details</span>
            <span className="ml-2 hidden font-mono group-open:inline">
              {faultTag(fault)}
            </span>
          </summary>
          <pre
            className={
              "mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words " +
              "rounded-md border border-border bg-surface-2 p-2 text-xs " +
              "text-muted"
            }
          >
            {fault.toText()}
          </pre>
          <button
            type="button"
            onClick={() => {
              // Best-effort: a webview without clipboard permission must not
              // turn a failure report into a second failure.
              void navigator.clipboard
                ?.writeText(fault.toText())
                .then(() => setCopied(true))
                .catch(() => setCopied(false));
            }}
            className={
              "mt-1 text-xs text-muted transition-colors hover:text-accent " +
              "pointer-coarse:min-h-11 pointer-coarse:px-2"
            }
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </details>
      )}
    </div>
  );
}
