import { studyProgress } from "../lib/studyProgress";
import LoadMore from "./LoadMore";
import type { DiscoveryStatus } from "../lib/episodeDiscovery";
import SubtitleContext from "./SubtitleContext";
import { Fragment, useEffect, useRef, useState } from "react";
import { api } from "../lib/instances";
import { guardAccount, optionalAccountSubject } from "../lib/accountSubject";
import { useStudyAccountRevision } from "../lib/studyAccountRevision";

import { watchReviewRequest, type WatchReviewItem } from "../lib/watchReview";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";

interface Assessment {
  id: string;
  lang: string;
  status: string;
  lineText: string;
  reason: string;
  show?: string;
  model?: string;
  checkedAtMs: number;
  evidence?: {
    lemma: string;
    surface: string;
    status: string;
    priorExposureDays: number;
    reviews: number;
  }[];
  pick?: {
    focus: string;
    meaning: string;
    quote?: string;
    targetLemmas?: string[];
  } | null;
}
type Row = { event?: Assessment; item?: WatchReviewItem };
function excerpt(line: string, quote?: string) {
  if (!quote?.trim()) return;
  if (line.includes(quote)) return quote;
  // The server accepts a quotation across subtitle line wraps. Keep
  // the original spacing when highlighting it.
  const letters = Array.from(line.matchAll(/\S/g));
  const compact = quote.replace(/\s/g, "");
  const offset = letters
    .map((m) => m[0])
    .join("")
    .indexOf(compact);
  if (offset < 0) return;
  const last = letters[offset + compact.length - 1];
  return line.slice(letters[offset].index, last.index + 1);
}

function sameSource(event: Assessment, item?: WatchReviewItem) {
  const pick = event.pick;
  if (pick?.quote && !excerpt(event.lineText, pick.quote)) return false;
  return (
    !item ||
    (event.lineText === item.lineText &&
      (!event.show || !item.show || event.show === item.show) &&
      (!pick?.focus || !item.focus || pick.focus === item.focus))
  );
}

function state({ event, item }: Row) {
  if (item?.dismissed || (!item && event?.status === "skipped"))
    return "Dismissed";
  if (item?.state === "candidate") return "Pending";
  if (item?.state === "scheduled" || event?.status === "saved")
    return "Accepted";
  return "Pending";
}

export default function SubtitleDecisions(props: {
  lang: string;
  hoverLimit: number;
  close: () => void;
}) {
  const key = JSON.stringify([props.lang, useStudyAccountRevision()]);
  return <DecisionList {...props} key={key} />;
}
function DecisionList({
  lang,
  hoverLimit,
  close,
}: {
  lang: string;
  hoverLimit: number;
  close: () => void;
}) {
  const [rows, setRows] = useState<Row[]>();
  const [limit, setLimit] = useState(20);
  const [filter, setFilter] = useState("All");
  const [detail, select] = useState<Row>();
  const [extra, updateExtra] = useState<DiscoveryStatus>();
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, message] = useState("");
  const pending = useRef<
    { id: string; rating: string; actionId: string } | undefined
  >(undefined);
  const [guard] = useState(() => guardAccount(api));
  const [owner] = useState(() => optionalAccountSubject(api.token));
  useEffect(() => {
    const request = new AbortController();
    let reset: ReturnType<typeof setTimeout>;
    function loadAllowance() {
      updateExtra(undefined);
      watchReviewRequest<DiscoveryStatus>(
        "/discover",
        "GET",
        undefined,
        request.signal,
      )
        .then((result) => {
          guard();
          if (
            request.signal.aborted ||
            owner !== optionalAccountSubject(api.token)
          )
            return;
          const delay = result.resetsAtMs - Date.now();
          if (delay > 0) {
            updateExtra(result);
            reset = setTimeout(
              loadAllowance,
              Math.min(86_400_000, Math.max(delay, 1000)),
            );
          }
        })
        .catch(() => {
          // Keep the decisions usable while the allowance is unavailable.
        });
    }
    loadAllowance();
    return () => {
      request.abort();
      clearTimeout(reset);
    };
  }, [owner, revision]);
  useEffect(() => {
    const request = new AbortController();
    message("");
    setRows(undefined);
    watchReviewRequest<{
      aiDecisions?: Assessment[];
      items: WatchReviewItem[];
    }>("", "GET", undefined, request.signal)
      .then(({ aiDecisions = [], items }) => {
        guard();
        if (
          request.signal.aborted ||
          owner !== optionalAccountSubject(api.token)
        )
          return;
        const byId = new Map(
          items
            .filter(
              (i) =>
                i.lang === lang &&
                (i.kind === "hover" || i.kind === "discovery"),
            )
            .map((i) => [i.id, i]),
        );
        const list: Row[] = [];
        const seen = new Set<string>();
        const latest = [...aiDecisions].sort(
          (a, b) => b.checkedAtMs - a.checkedAtMs,
        );
        for (const event of latest) {
          if (event.lang !== lang || !event.id || !event.lineText) continue;
          const item = byId.get(event.id);
          if (seen.has(event.id) || !sameSource(event, item)) continue;
          seen.add(event.id);
          list.push({ event, item });
          byId.delete(event.id);
        }
        for (const item of byId.values()) list.push({ item });
        const time = (r: Row) =>
          r.event?.checkedAtMs ?? r.item?.createdAtMs ?? 0;
        setRows(list.sort((a, b) => time(b) - time(a)));
      })
      .catch(() => {
        if (!request.signal.aborted)
          message("Couldn’t load subtitle decisions.");
      });
    return () => request.abort();
  }, [lang, revision, owner]);
  async function act(item: WatchReviewItem, rating: "admit" | "dismiss") {
    if (
      busy ||
      item.lang !== lang ||
      owner !== optionalAccountSubject(api.token)
    )
      return;
    setBusy(true);
    message("");
    try {
      guard();
      if (
        pending.current?.id !== item.id ||
        pending.current.rating !== rating
      ) {
        pending.current = {
          id: item.id,
          rating,
          actionId: crypto.randomUUID(),
        };
      }
      const progress = studyProgress();
      const updated = await watchReviewRequest<WatchReviewItem>(
        "/" + encodeURIComponent(item.id),
        "PUT",
        { rating, actionId: pending.current.actionId },
      );
      if (
        updated.id !== item.id ||
        updated.lang !== lang ||
        updated.episodeId !== item.episodeId ||
        (updated.textTiming === "untimed") !==
          (item.textTiming === "untimed") ||
        (item.textTiming !== "untimed" &&
          (updated.lineStartMs !== item.lineStartMs ||
            updated.lineEndMs !== item.lineEndMs)) ||
        updated.lineText !== item.lineText ||
        updated.focus !== item.focus
      )
        throw Error();
      guard();
      progress.confirm(updated);
      pending.current = undefined;
      setRows((old) =>
        old?.map((row) =>
          row.item?.id === item.id ? { ...row, item: updated } : row,
        ),
      );
      select(undefined);
      if (item.kind === "discovery" && rating === "admit")
        refresh((n) => n + 1);
    } catch {
      message("Couldn’t update this card. Try again.");
    } finally {
      setBusy(false);
    }
  }
  const actions = (item?: WatchReviewItem) =>
    item?.state === "candidate" && !item.dismissed ? (
      <div className="decision-actions">
        <button disabled={busy} onClick={() => void act(item, "admit")}>
          <Icon name="check" size={18} />
          Accept
        </button>
        <button disabled={busy} onClick={() => void act(item, "dismiss")}>
          Dismiss
        </button>
      </div>
    ) : null;
  function content(row: Row, full = false) {
    const { event, item } = row;
    const focus = item?.focus || event?.pick?.focus || "Subtitle";
    const targets = event?.pick?.targetLemmas;
    const line = item?.lineText || event?.lineText || "";
    const quote = excerpt(line, event?.pick?.quote);
    const evidence =
      event?.evidence?.filter((e) => {
        // The server records each lemma's first form in the cue, which
        // can precede a different inflection in the chosen quotation.
        const source = targets?.length ? line : quote || line;
        if (e.surface && !excerpt(source, e.surface)) return false;
        return targets?.length
          ? targets.includes(e.lemma)
          : e.lemma === focus || e.surface === focus;
      }) ?? [];
    const start = item?.lineStartMs;
    return (
      <>
        <div className="decision-state">
          <span>
            {item?.kind === "discovery" ? "Discovery" : "Paused hover"}
          </span>
          <span data-state={state(row)}>{state(row)}</span>
        </div>
        <strong lang={lang}>{focus}</strong>
        <small>{item?.meaning || event?.pick?.meaning}</small>
        <p>{item?.reason || event?.reason}</p>
        <SubtitleContext line={line} lang={lang} focus={quote || focus} />
        {full ? (
          <>
            <h3>Learning evidence</h3>
            <dl>
              {(item?.episodeTitle || event?.show) && (
                <>
                  <dt>Episode</dt>
                  <dd>{item?.episodeTitle || event?.show}</dd>
                </>
              )}
              {start != null && item?.textTiming !== "untimed" && (
                <>
                  <dt>Spoken at</dt>
                  <dd>
                    {String(Math.floor(start / 60000)).padStart(2, "0")}:
                    {String(Math.floor(start / 1000) % 60).padStart(2, "0")}
                  </dd>
                </>
              )}
              {evidence.map((evidence, i) => (
                <Fragment key={i}>
                  <dt>Word</dt>
                  <dd lang={lang}>{evidence.lemma}</dd>
                  <dt>Prior exposure days</dt>
                  <dd>{evidence.priorExposureDays}</dd>
                  <dt>Reviews</dt>
                  <dd>{evidence.reviews}</dd>
                  <dt>Soak vocabulary</dt>
                  <dd>{evidence.status}</dd>
                </Fragment>
              ))}
              {event?.model && (
                <>
                  <dt>Model</dt>
                  <dd>{event.model}</dd>
                </>
              )}
            </dl>
            {!evidence.length && (
              <p>
                No earlier vocabulary evidence was recorded for this suggestion.
              </p>
            )}
          </>
        ) : (
          <button className="decision-why" onClick={() => select(row)}>
            Why this word? <Icon name="chevronRight" size={15} />
          </button>
        )}
      </>
    );
  }
  const matches = rows?.filter(
    (row) => filter === "All" || state(row) === filter,
  );
  return (
    <ReadingDialog page title="Subtitle decisions" onClose={close}>
      <section className="decisions">
        <div className="decision-filters">
          {["All", "Pending", "Accepted", "Dismissed"].map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
            >
              {f}
            </button>
          ))}
        </div>
        <div className="decision-allowance">
          <span>
            <Icon name="pointer" size={16} /> Hovers · {hoverLimit}/day
          </span>
          {extra && (
            <span>
              <Icon name="sparkles" size={16} />
              Extra · {extra.used} / {extra.limit}
            </span>
          )}
        </div>
        {error && !detail && (
          <p role="alert">
            {error}{" "}
            {!rows && (
              <button onClick={() => refresh(revision + 1)}>Retry</button>
            )}
          </p>
        )}
        {!matches && !error && <p role="status">Loading decisions…</p>}
        {matches?.length === 0 && <p>No matching subtitle decisions.</p>}
        {matches?.slice(0, limit).map((row) => (
          <article key={row.event?.id ?? row.item?.id}>
            {content(row)}
            {actions(row.item)}
          </article>
        ))}
        {matches && matches.length > limit && (
          <LoadMore count={limit} load={() => setLimit(limit + 20)} />
        )}
      </section>
      {detail && (
        <ReadingDialog
          title="Why this word?"
          onClose={() => select(undefined)}
          footer={actions(detail.item)}
        >
          <div className="decisions">
            {error && <p role="alert">{error}</p>}
            {content(detail, true)}
          </div>
        </ReadingDialog>
      )}
    </ReadingDialog>
  );
}
