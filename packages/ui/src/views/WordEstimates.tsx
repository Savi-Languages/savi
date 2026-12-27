import { useEffect, useState } from "react";
import { api } from "../lib/instances";
import { calibrated, readCalibration } from "../lib/calibration";
import { placementKey, readPlacement } from "../lib/placement";
import { evidenceReader, learnerKey } from "../lib/localEvidence";
import { estimateWord, type Estimate } from "../lib/wordKnowledge";
import type { WordListRow } from "../lib/types";
import LoadingLabel from "./LoadingLabel";

const skills = [
  ["reading", "Reading"],
  ["listening", "Listening"],
  ["production", "Production"],
] as const;
export default function WordEstimates({ word }: { word: WordListRow }) {
  const [rows, setRows] = useState<Estimate[]>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let alive = true;
    const owner = learnerKey();
    async function load() {
      const [index, settings] = await Promise.all([
        import("../lib/studyFrequency"),
        api.getSettings("wordEstimates").catch(() => undefined),
      ]);
      if (!alive || learnerKey() !== owner) return;
      const placement = readPlacement(settings?.settings[placementKey]?.value);
      const key = word.lemma.normalize("NFKC");
      const rank = index.ranks.get(key);
      const input = {
        word: key,
        now: Date.now(),
        row: word,
        placement,
        band: rank === undefined ? undefined : Math.floor(rank / 1000),
        evidence: evidenceReader()(key),
      };
      const stats = readCalibration();
      setRows(
        skills.map(([channel]) =>
          calibrated(estimateWord(input, channel), channel, stats),
        ),
      );
    }
    void load().catch(() => {
      if (alive) setError(true);
    });
    return () => {
      alive = false;
    };
  }, [word]);
  if (error) return <p>Estimates unavailable.</p>;
  if (!rows) return <LoadingLabel>Checking progress…</LoadingLabel>;
  return (
    <div className="mb-3 space-y-2 text-sm">
      <h4 className="font-medium">Estimated recall</h4>
      {skills.map(([skill, label], index) => {
        const { probability, confidence } = rows[index];
        return (
          <div key={skill} className="flex flex-wrap justify-between gap-1">
            <span>{label}</span>
            {probability === null ? (
              <span className="text-muted">No evidence yet</span>
            ) : (
              <span className="tabular-nums">
                {Math.round(probability * 100)}%
                <span className="text-muted"> · {confidence} confidence</span>
              </span>
            )}
          </div>
        );
      })}
      <p className="text-xs text-muted">
        Estimates combine account history and practice on this device.
      </p>
    </div>
  );
}
