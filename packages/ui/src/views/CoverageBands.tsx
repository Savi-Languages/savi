import VocabularyNote from "./VocabularyNote";
import WordProgress, { BrowseWords } from "./WordProgress";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useMemo, useState } from "react";
import { startOfLocalDay } from "../lib/localDays";
import { useLocalDay } from "../lib/useLocalDay";
import { toSaviError, type SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import type { DistributionResponse } from "../lib/types";
import FaultNotice from "./FaultNotice";
import StudyCoverage from "./StudyCoverage";
import { GAIN_PERIODS, Summary } from "./stats/CoverageSummary";
import { Legend, BandHistogram, Domains } from "./stats/BandHistogram";

export default function CoverageBands({
  coast = false,
}: { coast?: boolean } = {}) {
  const lang = useAppLang();
  const { timeZone, start: todayStart } = useLocalDay();
  const [selectedDays, setSelectedDays] = useState<number>();

  // The cutoffs, as LOCAL midnights.
  //
  // These used to be `now - days * 24h` on the server, which made the chip
  // labelled "Today" cover the last 24 rolling hours — so at 23:00 it was
  // mostly yesterday, which is exactly what the founder saw. A local day is a
  // calendar fact, and the calendar lives on this side: the server takes UTC
  // instants and does no date arithmetic, the same contract
  // `/v2/stats/engagement` follows.
  //
  // `days` counts calendar days INCLUSIVE of today, matching the Learning Time
  // range selector: "7d" is today plus the six before it, not 168 hours.
  const windows = useMemo(() => {
    return GAIN_PERIODS.map((days) => ({
      days,
      label: days === 1 ? "Today" : `${days} days`,
      fromMs: startOfLocalDay(todayStart, timeZone, 1 - days),
    }));
  }, [timeZone, todayStart]);
  const [data, setData] = useState<DistributionResponse | null>(null);
  const [state, setState] = useState<
    "loading" | "ready" | "unavailable" | "error"
  >("loading");
  const [error, setError] = useState<SaviError | null>(null);

  useEffect(() => {
    let alive = true;
    setState("loading");
    api
      .wordsDistribution(
        lang,
        windows.map((w) => w.fromMs),
      )
      .then((r) => {
        if (!alive) return;
        setData(r);
        setState("ready");
      })
      .catch((e: unknown) => {
        if (!alive) return;
        // 501 means "no frequency list for this language", which is a fact
        // about the deployment, not a failure the user should see as one.
        const status = (e as { status?: number } | null)?.status;
        if (status === 501) {
          setState("unavailable");
          return;
        }
        setError(
          toSaviError(e, {
            component: "ui.coverageBands",
            code: "coverage_unloadable",
          }),
        );
        setState("error");
      });
    return () => {
      alive = false;
    };
  }, [lang, windows]);

  const browse = coast ? <BrowseWords /> : null;
  if (state === "loading")
    return (
      <VocabularyNote>
        {browse}
        <LoadingLabel>Loading…</LoadingLabel>
      </VocabularyNote>
    );
  if (state === "unavailable") {
    return (
      <VocabularyNote>
        {browse}
        Frequency bands aren't available for this language yet. Use Browse all
        words to open your tracked vocabulary.
      </VocabularyNote>
    );
  }
  if (state === "error" || !data)
    return (
      <VocabularyNote>
        {browse}
        {error ? <FaultNotice fault={error} /> : "Couldn't load coverage."}
      </VocabularyNote>
    );

  // Bands past the user's reach are all-zero and just push the interesting
  // rows off screen; show through the last band they've touched, plus one.
  const lastTouched = data.bands.reduce(
    (last, b, i) => (b.known + b.wordBox + b.new > 0 ? i : last),
    0,
  );
  const visible = data.bands.slice(
    0,
    Math.min(data.bands.length, lastTouched + 2),
  );
  const totals = visible.reduce(
    (acc, b) => ({ known: acc.known + b.known, total: acc.total + b.total }),
    { known: 0, total: 0 },
  );

  const offListTotal =
    data.offList.known + data.offList.wordBox + data.offList.new;

  const detail = (
    <section className="flex flex-col gap-4">
      {data.summary && (
        <Summary
          summary={data.summary}
          windows={windows}
          selectedDays={selectedDays}
          onSelectDays={setSelectedDays}
        />
      )}

      <header className="flex flex-col items-start gap-1">
        <h2 className="text-base font-semibold text-text">
          Frequency coverage
        </h2>
        {/* Scoped explicitly: this counts only the lemmas in the bands shown,
            so it is legitimately smaller than the Known figure in the summary
            above, which counts the whole vocabulary including off-list words.
            Without the qualifier the two read as a contradiction. */}
        {totals.total > 0 && (
          <p className="text-sm text-muted">
            You know {totals.known.toLocaleString()} of{" "}
            {totals.total.toLocaleString()} words in these bands.
          </p>
        )}
      </header>

      <Legend />

      <BandHistogram bands={visible} />
      {lang === "ja" && <StudyCoverage />}
      <details className="text-sm text-muted">
        <summary className="min-h-12 cursor-pointer py-3">
          How ranks are counted
        </summary>
        <p>
          Each band covers 1,000 frequency ranks. Inflected forms count as one
          word, and the totals exclude function words such as particles.
        </p>
      </details>

      {data.supersenses.length > 0 && <Domains domains={data.supersenses} />}

      {offListTotal > 0 && (
        <p className="text-xs text-muted">
          {offListTotal.toLocaleString()} tracked word
          {offListTotal === 1 ? "" : "s"} outside this ranked list.
        </p>
      )}
    </section>
  );
  return coast && data.summary ? (
    <WordProgress data={data} windows={windows} detail={detail} />
  ) : (
    <>
      {browse}
      {detail}
    </>
  );
}
