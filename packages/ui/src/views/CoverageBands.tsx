// Lexical coverage by frequency band (SV-22).
//
// The claim this makes is Nation's: not "you know 4,000 words" — a number with
// no ceiling and no meaning — but "you know 640 of the 872 commonest content
// words you'll actually hear". A denominator is what turns a vocabulary count
// into a coverage statement, which is why the bands report their real size
// rather than a nominal 1000.

import { useEffect, useMemo, useState } from "react";
import { currentTimeZone, startOfLocalDay } from "../lib/localDays";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { describeError } from "../lib/api";
import { api } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import type {
  BandCoverage,
  DistributionResponse,
  DomainCoverage,
  WordsSummary,
} from "../lib/types";

/** Gain periods, newest-first. `days: 1` means "since local midnight", not
 *  "the last 24 hours" — see `windows` below. */
const GAIN_PERIODS = [1, 7, 30, 90] as const;

export default function CoverageBands() {
  const lang = useAppLang();
  const timeZone = useMemo(() => currentTimeZone(), []);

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
    const todayStart = startOfLocalDay(Date.now(), timeZone);
    return GAIN_PERIODS.map((days) => ({
      days,
      label: days === 1 ? "Today" : `${days}d`,
      fromMs: startOfLocalDay(todayStart - (days - 1) * 24 * 3_600_000, timeZone),
    }));
  }, [timeZone]);
  const [data, setData] = useState<DistributionResponse | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "unavailable" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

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
        setError(describeError(e));
        setState("error");
      });
    return () => {
      alive = false;
    };
  }, [lang, windows]);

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
      {data.summary && <Summary summary={data.summary} windows={windows} />}

      <header className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">Coverage by frequency band</h2>
        <span
          className="cursor-help text-xs text-muted/70 decoration-dotted underline-offset-2 hover:underline"
          title={
            "Each bin covers 1000 ranks of a Spanish subtitle frequency list, but holds fewer than 1000 bars' worth of words — two reasons. " +
            "Inflections collapse: es/son/era/fue/ser are five of the commonest words and one lemma, counted once at its best rank. " +
            "And function words (de, que, no, la…) are dropped everywhere in Savi, so they never enter a bin. " +
            "What's left is the distinct content words you could actually learn, which is the only honest denominator for a coverage claim."
          }
        >
          how much of the commonest vocabulary you've met
        </span>
        {/* Scoped explicitly: this counts only the lemmas in the bands shown,
            so it is legitimately smaller than the Known figure in the summary
            above, which counts the whole vocabulary including off-list words.
            Without the qualifier the two read as a contradiction. */}
        {totals.total > 0 && (
          <span
            className="ml-auto cursor-help text-sm text-muted decoration-dotted underline-offset-2 hover:underline"
            title="Counts only words inside the frequency bands charted below. The Known figure above also includes words too rare for the list — proper nouns, jargon, and anything past the top few thousand."
          >
            <span className="tabular-nums text-text">{totals.known}</span> of{" "}
            <span className="tabular-nums text-text">{totals.total}</span> known in these bands
          </span>
        )}
      </header>

      <Legend />

      <BandHistogram bands={visible} />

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

/** The headline row, mirroring the Learning Time tab's Total/Streak strip so
 *  the two tabs answer their first question the same way — followed by the
 *  movement row, which answers the second one ("am I getting anywhere?").
 *
 *  Totals and gains are deliberately separate rows rather than one row with
 *  badges: they answer different questions, and only one of them has a period
 *  to choose. */
interface GainWindow {
  days: number;
  label: string;
  fromMs: number;
}

function Summary({ summary, windows }: { summary: WordsSummary; windows: GainWindow[] }) {
  const { known, wordBox, new: seenOnce } = summary;
  // Defensive despite the type saying otherwise: `WordsSummary` describes the
  // CONTRACT, not what a running server actually sent. `dev-local.sh` reuses a
  // cloud already serving on :8080, so an app can outlive the process it talks
  // to by several releases — and a `gains.find` on a payload that predates the
  // field is an exception during render, which unmounts the entire app.
  const gains = summary.gains ?? [];
  // The server echoes each cutoff back; this side owns what it MEANS.
  const gainFor = (w: GainWindow) => gains.find((g) => g.fromMs === w.fromMs) ?? null;
  // Default to the shortest window that shows any movement at all. Landing on
  // a row of zeroes reads as "you did nothing" when it usually means "not
  // today" — and the founder's reason for wanting 1d was to see today's
  // progress, which is only motivating when there is some.
  const firstNonEmpty = windows.find((w) => {
    const g = gainFor(w);
    return g !== null && g.known + g.wordBox + g.new > 0;
  });
  const [windowDays, setWindowDays] = useState<number>(
    firstNonEmpty?.days ?? windows[windows.length - 1]?.days ?? 7,
  );
  const active = windows.find((w) => w.days === windowDays) ?? null;
  const gain = active === null ? null : gainFor(active);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-3 gap-3">
        <Stat
          label="Known"
          value={known}
          title="Words whose every sense holds for 21+ days — Anki's mature-card line."
        />
        <Stat
          label="Learning"
          value={wordBox}
          title="Met more than once, or flagged/mined, but not yet holding for 21 days. Most of an active vocabulary lives here."
        />
        <Stat
          label="Seen once"
          value={seenOnce}
          title="A single exposure and no deliberate evidence — first encounters that haven't repeated yet."
        />
      </div>

      {gains.length > 0 && (
      <section className="rounded-card border border-border bg-surface p-4">
        <header className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-medium text-muted">Words gained</h2>
          <span
            className="cursor-help text-xs text-muted/70 decoration-dotted underline-offset-2 hover:underline"
            title="Words that MOVED INTO each state during the period, not words sitting in it. A word that was seen-once last week and is learning today counts as learning gained — once, under its new state, not twice."
          >
            what moved, not what's there
          </span>
          <div className="ml-auto flex gap-1" role="group" aria-label="Gain period">
            {windows.map((w) => (
              <button
                key={w.days}
                type="button"
                onClick={() => setWindowDays(w.days)}
                aria-pressed={windowDays === w.days}
                className={
                  "min-h-9 rounded-[10px] border px-3 text-sm transition-colors " +
                  (windowDays === w.days
                    ? "border-accent bg-accent-dim text-accent"
                    : "border-border text-muted hover:bg-surface-2 hover:text-text")
                }
              >
                {w.label}
              </button>
            ))}
          </div>
        </header>

        {gain === null || gain.known + gain.wordBox + gain.new === 0 ? (
          <p className="mt-3 text-sm text-muted">
            {windowDays === 1
              ? "Nothing new yet today — watch something and it'll show up here."
              : `No new words in the last ${windowDays} days.`}
          </p>
        ) : (
          <div className="mt-3 grid grid-cols-3 gap-3">
            <Gain label="known" value={gain.known} color="var(--color-word-known)" />
            <Gain label="learning" value={gain.wordBox} color="var(--color-word-learning)" />
            <Gain label="seen once" value={gain.new} color="var(--color-word-seen)" />
          </div>
        )}
      </section>
      )}
    </div>
  );
}

/** A gain figure. Zero renders as a muted dash, not "+0" — a decorated zero
 *  claims an event that didn't happen. */
function Gain({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span
        className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-border"
        style={{ background: color }}
        aria-hidden
      />
      <span className="text-lg font-semibold tabular-nums" style={value > 0 ? { color } : undefined}>
        {value > 0 ? `+${value}` : "—"}
      </span>
      <span className="truncate text-xs text-muted">{label}</span>
    </div>
  );
}

function Stat({ label, value, title }: { label: string; value: number; title: string }) {
  return (
    <div className="cursor-help rounded-card border border-border bg-surface p-3" title={title}>
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value.toLocaleString()}</div>
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-card border border-dashed border-border bg-surface p-6 text-center text-sm text-muted">
      {children}
    </div>
  );
}

/** Coverage as a stacked histogram: bins over word rank, segments ordered
 *  strongest evidence (known) to weakest (never met).
 *
 *  A true histogram, not a bar chart of categories: rank is one continuous
 *  quantity, the bins tile it without gaps, and the axis is therefore ticked
 *  at the bin EDGES (0, 1000, 2000, …) rather than labelled per bar. That is
 *  what lets the eye read the slope — how far out the vocabulary reaches —
 *  instead of comparing four unrelated columns. Bars are absolute counts, not
 *  normalized, which is why later bins look emptier: they genuinely are.
 *
 *  Recharts has no histogram type, so it is built from a numeric x-axis: each
 *  bar sits on its bin's CENTRE, the domain spans the full rank range, and
 *  `barCategoryGap={0}` makes each bar exactly one bin wide. Edges then fall
 *  where the ticks are. */
function BandHistogram({ bands }: { bands: BandCoverage[] }) {
  const data = useMemo(
    () =>
      bands.map((b) => ({
        label: b.label,
        // The bin centre — a bar's anchor on a continuous axis.
        center: (b.startRank + b.endRank) / 2,
        known: b.known,
        learning: b.wordBox,
        seen: b.new,
        untracked: b.untracked,
        total: b.total,
      })),
    [bands],
  );

  // Edge ticks, thinned so they never collide on a narrow viewport: every
  // bin boundary at four bins, every other one at eight, and so on. The first
  // and last edge are always kept — they're the axis's actual extent.
  const { domain, ticks } = useMemo(() => {
    if (bands.length === 0) return { domain: [0, 1] as [number, number], ticks: [0, 1] };
    const lo = bands[0].startRank;
    const hi = bands[bands.length - 1].endRank;
    const stride = Math.ceil(bands.length / 6);
    const edges: number[] = [];
    for (let i = 0; i < bands.length; i += stride) edges.push(bands[i].startRank);
    if (edges[edges.length - 1] !== hi) edges.push(hi);
    return { domain: [lo, hi] as [number, number], ticks: edges };
  }, [bands]);

  const SEGMENTS: Array<[keyof (typeof data)[number], string, string]> = [
    ["known", "var(--color-word-known)", "known"],
    ["learning", "var(--color-word-learning)", "learning"],
    ["seen", "var(--color-word-seen)", "seen once"],
    ["untracked", "var(--color-word-unmet)", "not met yet"],
  ];

  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }} barCategoryGap={0}>
          <XAxis
            dataKey="center"
            type="number"
            domain={domain}
            ticks={ticks}
            tickFormatter={(v: number) => (v >= 1000 ? `${v / 1000}k` : String(v))}
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={{ stroke: "var(--color-border)" }}
            tickLine={{ stroke: "var(--color-border)" }}
            height={40}
            label={{
              value: "word rank — commonest first",
              position: "insideBottom",
              offset: 0,
              fill: "var(--color-muted)",
              fontSize: 11,
            }}
          />
          <YAxis
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={54}
            label={{
              value: "content words in this bin",
              angle: -90,
              position: "insideLeft",
              fill: "var(--color-muted)",
              fontSize: 11,
              style: { textAnchor: "middle" },
            }}
          />
          <Tooltip
            cursor={{ fill: "var(--color-surface-2)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              // The x-axis is numeric now, so Recharts' `label` is the bin
              // centre; the readable range lives on the row.
              const row = payload[0].payload as { total: number; known: number; label: string };
              return (
                <div className="rounded-[10px] border border-border bg-surface-2 p-2 text-xs shadow-lg">
                  <div className="mb-1 font-medium text-text">
                    {row.label}
                    <span className="ml-2 font-normal text-muted">
                      {Math.round((row.known / Math.max(row.total, 1)) * 100)}% known
                    </span>
                  </div>
                  {[...payload].reverse().map((p) => (
                    <div key={p.dataKey as string} className="flex items-center gap-2">
                      <span
                        className="inline-block h-2 w-2 rounded-full"
                        style={{ background: p.color }}
                      />
                      <span className="text-muted">
                        {SEGMENTS.find(([k]) => k === p.dataKey)?.[2] ?? String(p.dataKey)}
                      </span>
                      <span className="ml-auto tabular-nums text-text">{p.value as number}</span>
                    </div>
                  ))}
                  <div className="mt-1 border-t border-border pt-1 text-right text-text">
                    <span className="tabular-nums">{row.total}</span> distinct content words
                    <div className="text-[10px] font-normal text-muted">
                      of 1000 ranks — inflections collapse, function words dropped
                    </div>
                  </div>
                </div>
              );
            }}
          />
          {SEGMENTS.map(([key, color]) => (
            <Bar
              key={key}
              dataKey={key as string}
              stackId="b"
              fill={color}
              stroke="var(--color-bg)"
              strokeWidth={1}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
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
 *  the rows themselves stay free of repeated text.
 *
 *  Each label carries its definition on hover. "Known" in particular is not
 *  self-evident: it means Anki's maturity line, not "you've seen it a lot",
 *  and a reader who assumes the latter will mistrust the chart the first time
 *  a familiar word sits outside it. */
function Legend() {
  const items: Array<[string, string, string]> = [
    [
      "var(--color-word-known)",
      "known",
      "Every sense holds for at least 21 days — Anki's mature-card line. Reached by marking a word known, importing a mature Anki card, reviewing it successfully, or simply meeting it enough times: passive encounters build stability too, just more slowly. Spacing matters more than volume — about 14 glossed encounters spread over weeks will do it, where the same 14 on consecutive days will not.",
    ],
    [
      "var(--color-word-learning)",
      "learning",
      "Met more than once, or explicitly flagged/mined, but not yet holding for 21 days. This is where most of an active vocabulary lives.",
    ],
    [
      "var(--color-word-seen)",
      "seen once",
      "Exactly one exposure and no deliberate evidence — a first encounter that hasn't repeated yet.",
    ],
    [
      "var(--color-word-unmet)",
      "not met yet",
      "In the frequency list for this band, but absent from everything you've watched, reviewed or imported. The room left to grow.",
    ],
  ];
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      {items.map(([color, label, definition]) => (
        <li
          key={label}
          className="flex cursor-help items-center gap-1.5 decoration-dotted underline-offset-2 hover:underline"
          title={definition}
        >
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
