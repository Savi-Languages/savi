import { useEffect, useState } from "react";
import { formatDuration } from "../lib/format";
import { verifyMixSource, type Clip, type Copy } from "../lib/offlineMix";
import type { Sidecar } from "../lib/types";

// The queue uses condensed playback time. Show the original scene time
// to the learner, but never use it as a seek into the downloaded file.
export default function MixScene({
  copy,
  clip,
  owner,
  unavailable,
}: {
  copy: Copy;
  clip: Clip;
  owner: string;
  unavailable(copy: Copy): void;
}) {
  const [open, show] = useState(false);
  const [scene, setScene] = useState<Sidecar>();
  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    void verifyMixSource(copy, owner, request.signal).then(
      (track) => {
        if (!request.signal.aborted) setScene(track);
      },
      () => {
        if (!request.signal.aborted) unavailable(copy);
      },
    );
    return () => request.abort();
  }, [open, copy, owner, clip]);
  const lines = scene?.lines ?? [];
  const first = lines.findIndex((line) => line.startMs === clip.start);
  const last = lines.findIndex(
    (line, i) => i >= first && line.endMs === clip.end,
  );
  const start = Math.max(0, first - 1);
  const stamp = lines[first]?.sourceStartMs;
  return (
    <div className="mix-scene">
      <button
        type="button"
        className="coast-sheet-row"
        aria-expanded={open}
        onClick={() => {
          setScene(undefined);
          show(!open);
        }}
      >
        {open ? "Close scene" : "Open scene"}
      </button>
      {open &&
        scene &&
        (first < 0 || last < first ? (
          <p role="alert">No matching scene. Rebuild this mix.</p>
        ) : (
          <section aria-label="Original scene">
            <strong>
              Original scene
              {Number.isFinite(stamp) &&
                stamp >= 0 &&
                " · " + formatDuration(stamp)}
            </strong>
            {lines.slice(start, last + 2).map((line, i) => (
              <p key={i} lang={scene.lang}>
                {i + start >= first && i + start <= last ? (
                  <mark>{line.text}</mark>
                ) : (
                  line.text
                )}
              </p>
            ))}
          </section>
        ))}
    </div>
  );
}
