import { useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import { useStudyProgress } from "../lib/studyProgress";
import type { WatchReviewItem } from "../lib/watchReview";

export default function MomentBookmark({ item }: { item: WatchReviewItem }) {
  const store = useStudyProgress();
  const { saved } = store.status(item);
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  async function toggle() {
    setBusy(true);
    report("");
    try {
      if (saved) await store.write({ ...item, id: "" }, "remove_bookmark");
      else await store.write(item, "bookmark");
    } catch {
      report(
        saved
          ? "Couldn’t remove this moment. Try again."
          : "Couldn’t save this moment. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="coast-sheet-row"
        aria-pressed={saved}
        disabled={busy || store.checking}
        aria-busy={busy || undefined}
        onClick={() => void toggle()}
      >
        <Glyph name="Bookmark" />
        {busy ? "Updating…" : saved ? "Remove from Saved" : "Save moment"}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
