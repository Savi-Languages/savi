import type { NetflixCandidate, NetflixResearch } from "./suggestions";
import {
  sourceEvidence,
  sourcePassages,
  type EvidenceQuote,
} from "../netflixEvidence";

interface CatalogRecord {
  record: number;
  title: string;
  allowedCandidates: string[];
}

export function buildEvidenceOptions(
  records: CatalogRecord[],
  candidates: NetflixCandidate[],
  research: NetflixResearch,
) {
  const passages = sourcePassages(research).sort(
    (a, b) => a.quote.length - b.quote.length,
  );
  const evidenceOptions: {
    id: number;
    record: number;
    candidate: string;
    evidence: EvidenceQuote[];
  }[] = [];
  for (const record of records)
    for (const candidate of candidates.filter((c) =>
      record.allowedCandidates.includes(c.key),
    )) {
      // Prefer the shortest sufficient original passage and bound payload
      // growth.
      const proof = passages.find(
        (p) => sourceEvidence(record.title, candidate, [p], research).length,
      );
      if (proof)
        evidenceOptions.push({
          id: evidenceOptions.length,
          record: record.record,
          candidate: candidate.key,
          evidence: [proof],
        });
    }
  return evidenceOptions;
}
