import { useEffect, useState } from "react";
import { studyVocabulary } from "../lib/vocabularySetup";
import { guardAccount } from "../lib/accountSubject";
import { api } from "../lib/instances";
import LoadingLabel from "./LoadingLabel";
import RecallCheck from "./RecallCheck";

export default function StudyCoverage() {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const check = guardAccount(api);
    async function refresh() {
      const [index, data] = await Promise.all([
        import("../lib/studyFrequency"),
        studyVocabulary(controller.signal),
      ]);
      check();
      if (controller.signal.aborted) return;
      const words = index.normalizedBuckets(data);
      const row = index.studyCoverage(words)[index.targetBand(words)];
      setNote(
        row.known >= row.goal
          ? "Every group has reached the 65% practice target."
          : "Group " +
              (row.band + 1) +
              " · " +
              row.known +
              " of " +
              row.total +
              " known · Next target " +
              row.goal,
      );
    }
    void refresh().catch(() => {
      if (!controller.signal.aborted)
        setNote("Couldn’t load practice progress. Reopen to retry.");
    });
    return () => controller.abort();
  }, [open]);
  return (
    <details
      onToggle={(e) => {
        setOpen(e.currentTarget.open);
        if (!e.currentTarget.open) setNote("");
      }}
    >
      <summary className="min-h-11 cursor-pointer py-3 text-sm">
        Vocabulary progress and recall
      </summary>
      {open && (
        <div className="space-y-1 pb-2 text-sm">
          <p role="status">
            {note || <LoadingLabel>Checking words…</LoadingLabel>}
          </p>
          <p className="text-muted">
            Only words eligible for episode suggestions count here. Each group
            advances at 65% known.
          </p>
          <RecallCheck />
        </div>
      )}
    </details>
  );
}
