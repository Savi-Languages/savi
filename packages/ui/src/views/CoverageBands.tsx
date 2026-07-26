// Lexical coverage by frequency band (SV-22).
//
// The claim this makes is Nation's: not "you know 4,000 words" — a number with
// no ceiling and no meaning — but "you know 640 of the 872 commonest content
// words you'll actually hear". A denominator is what turns a vocabulary count
// into a coverage statement, which is why the bands report their real size
// rather than a nominal 1000.

import { useEffect, useState } from "react";
import { describeError } from "../lib/api";
import { api } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import type { BandCoverage, DistributionResponse, DomainCoverage } from "../lib/types";

export default function CoverageBands() {
  const lang = useAppLang();
  const [data, setData] = useState<DistributionResponse | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setState("loading");
    api
      .wordsDistribution(lang)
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
        setError(describeError(e));
        setState("error");
      });
    return () => {
      alive = false;
    };
  }, [lang]);

  if (state === "loading") return <Note>Loading…</Note>;
  if (state === "unavailable") {
    return (
      <Note>
        Frequency bands aren't available for this language yet — they need a word-frequency
        list, and only Spanish ships one so far.
      </Note>
    );
  }
  if (state === "error" || !data) return <Note>Couldn't load coverage — {error}</Note>;

  // Bands past the user's reach are all-zero and just push the interesting
  // rows off screen; show through the last band they've touched, plus one.
  const lastTouched = data.bands.reduce(
    (last, b, i) => (b.known + b.wordBox + b.new > 0 ? i : last),
    0,
  );
  const visible = data.bands.slice(0, Math.min(data.bands.length, lastTouched + 2));
  const totals = visible.reduce(
    (acc, b) => ({ known: acc.known + b.known, total: acc.total + b.total }),
    { known: 0, total: 0 },
  );

  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">Coverage by frequency band</h2>
        <span className="text-xs text-muted/70">
          how much of the commonest vocabulary you've met
        </span>
        {totals.total > 0 && (
          <span className="ml-auto text-sm tabular-nums text-text">
            {totals.known} / {totals.total} known
          </span>
        )}
      </header>

      <Legend />

      <ul className="flex flex-col gap-2">
        {visible.map((band) => (
          <BandRow key={band.band} band={band} />
        ))}
      </ul>

      {data.supersenses.length > 0 && <Domains domains={data.supersenses} />}

      {data.offList.known + data.offList.wordBox + data.offList.new > 0 && (
        <p className="text-xs text-muted">
          Plus {data.offList.known + data.offList.wordBox + data.offList.new} word
          {data.offList.known + data.offList.wordBox + data.offList.new === 1 ? "" : "s"} rarer
          than the top {data.bands.length * 1000} — names, jargon, and the genuinely obscure.
        </p>
      )}
    </section>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-border bg-surface p-6 text-center text-sm text-muted">
      {children}
    </div>
  );
}

function BandRow({ band }: { band: BandCoverage }) {
  const total = Math.max(band.total, 1);
  const pct = (n: number) => `${(n / total) * 100}%`;

  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-baseline gap-2 text-sm">
        <span className="w-20 shrink-0 tabular-nums text-muted">{band.label}</span>
        <span className="tabular-nums text-text">
          {band.known}
          <span className="text-muted"> / {band.total}</span>
        </span>
        <span className="ml-auto shrink-0 tabular-nums text-xs text-muted">
          {Math.round((band.known / total) * 100)}% known
        </span>
      </div>
      <div
        className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-2"
        role="img"
        aria-label={`${band.label}: ${band.known} known, ${band.wordBox} learning, ${band.new} seen once, ${band.untracked} not yet met, of ${band.total}`}
      >
        {/* Known → learning → seen-once → untouched: left to right is
            strongest evidence to weakest, so the bar reads as progress. */}
        <div style={{ width: pct(band.known) }} className="bg-success" />
        <div style={{ width: pct(band.wordBox) }} className="bg-accent" />
        <div style={{ width: pct(band.new) }} className="bg-accent-dim" />
      </div>
    </li>
  );
}

/** What KIND of vocabulary the user has, from WordNet's lexicographer files.
 *
 *  Capped at twelve: the tail is a long list of one- and two-word domains that
 *  says nothing, and the point of this chart is the shape of someone's
 *  interests, not an inventory. */
function Domains({ domains }: { domains: DomainCoverage[] }) {
  const shown = domains.slice(0, 12);
  const max = Math.max(...shown.map((d) => d.known + d.wordBox + d.new), 1);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">Where your words come from</h2>
        <span className="text-xs text-muted/70">semantic domains, commonest first</span>
      </div>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {shown.map((d) => {
          const total = d.known + d.wordBox + d.new;
          return (
            <li key={d.domain} className="flex flex-col gap-1">
              <div className="flex items-baseline gap-2 text-sm">
                <span className="truncate text-text">{d.label}</span>
                <span className="ml-auto shrink-0 tabular-nums text-xs text-muted">{total}</span>
              </div>
              <div
                className="flex h-2 w-full overflow-hidden rounded-full bg-surface-2"
                role="img"
                aria-label={`${d.label}: ${d.known} known, ${d.wordBox} learning, ${d.new} seen once`}
              >
                <div style={{ width: `${(d.known / max) * 100}%` }} className="bg-success" />
                <div style={{ width: `${(d.wordBox / max) * 100}%` }} className="bg-accent" />
                <div style={{ width: `${(d.new / max) * 100}%` }} className="bg-accent-dim" />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One swatch row explaining every bar on this tab — the bands above and the
 *  domains below share the same four colours, so one legend covers both and
 *  the rows themselves stay free of repeated text. */
function Legend() {
  const items: Array<[string, string]> = [
    ["var(--color-success)", "known"],
    ["var(--color-accent)", "learning"],
    ["var(--color-accent-dim)", "seen once"],
    ["var(--color-surface-2)", "not met yet"],
  ];
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      {items.map(([color, label]) => (
        <li key={label} className="flex items-center gap-1.5">
          <span
            className="inline-block h-2.5 w-2.5 rounded-full border border-border"
            style={{ background: color }}
            aria-hidden
          />
          {label}
        </li>
      ))}
    </ul>
  );
}
