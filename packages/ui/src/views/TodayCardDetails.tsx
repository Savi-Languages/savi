import { useEffect, useMemo, useRef, useState } from "react";
import type { TodayPrompt } from "../lib/todayReview";
import { loadTodayDetails, todayScope } from "../lib/todayReviewClient";
import { splitCardSections, type RichReviewCard } from "../lib/reviewCard";
import { todayDetailSections, type TodayCardDisplay, type TodayDetailSection } from "../lib/todayCardDisplay";
import { highlightCardSentence } from "../lib/reviewTargetHighlight";
import { safeCardNode } from "./ReviewCardDetails";

export default function TodayCardDetails({ prompt, line, scope, source, display }: {
  prompt: TodayPrompt; line: string; scope: string; source?: string; display: TodayCardDisplay["back"];
}) {
  const [card, setCard] = useState<RichReviewCard | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [generationError, setGenerationError] = useState("");
  const request = useRef(0);
  const inFlight = useRef(false);
  useEffect(() => {
    const id = ++request.current;
    inFlight.current = false;
    setCard(null); setError(false); setGenerating(false); setGenerationError("");
    loadTodayDetails(scope, prompt, line, source).then(result => {
      if (id === request.current && todayScope() === scope) setCard(result);
    }).catch(() => { if (id === request.current && todayScope() === scope) setError(true); });
    return () => { ++request.current; };
  }, [prompt, line, scope, source, retry]);
  async function generate() {
    if (inFlight.current || todayScope() !== scope) return;
    const id = request.current;
    inFlight.current = true; setGenerating(true); setGenerationError("");
    try {
      const result = await loadTodayDetails(scope, prompt, line, source, true);
      if (id !== request.current || todayScope() !== scope) return;
      if (!result.enriched) throw Error("No AI explanation returned");
      setCard(result);
    } catch {
      if (id === request.current && todayScope() === scope)
        setGenerationError("AI could not generate an explanation. Your dictionary details are still available.");
    } finally {
      if (id === request.current && todayScope() === scope) { inFlight.current = false; setGenerating(false); }
    }
  }
  const sections = useMemo(() => {
    const result = card ? splitCardSections(card.html) : {};
    highlightCardSentence(result.furigana, prompt.target);
    return result;
  }, [card?.html, prompt.target]);
  if (error) return <div role="status">
    <p>Extra details could not load. You can still rate your original recall.</p>
    <button className="today-details-action" onClick={() => setRetry(n => n + 1)}>Retry details</button>
  </div>;
  if (!card) return <p role="status">Loading Savi details…</p>;
  return <div className="space-y-4">
    <p className="text-xs text-muted">{card.enriched ? "Dictionary details and saved AI explanations" : "Dictionary details"}. The target answer above is what you are grading.</p>
    {!card.enriched && <button className="today-details-action" disabled={generating} onClick={() => void generate()}>
      {generating ? "Generating explanation…" : generationError ? "Retry AI explanation" : "Generate explanation with AI"}
    </button>}
    {generating && <p role="status" className="text-sm text-muted">AI is preparing this explanation. You can keep reviewing.</p>}
    {generationError && <p role="alert" className="text-sm">{generationError}</p>}
    {(Object.entries(todayDetailSections) as [TodayDetailSection, string][]).filter(([key]) => display[key]).map(([key, label]) => {
      const elements = sections[key];
      if (!elements?.length) return null;
      return <section key={key} aria-label={label} className="space-y-2">
        <h3 className="font-medium">{label}{key === "pitch" ? " · AI suggestion" : ""}</h3>
        {elements.map((element, i) => safeCardNode(element, {}, i))}
      </section>;
    })}
  </div>;
}
