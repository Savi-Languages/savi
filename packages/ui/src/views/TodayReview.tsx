import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAppLang } from "../lib/appLang";
import { knowledgeRevision, subscribeKnowledge } from "../lib/knowledgeChanges";
import { composeToday, episodeKey, repeatTodayWord, removeTodayTarget, todayEpisodes, type TodayPrompt } from "../lib/todayReview";
import { SidecarCache } from "../lib/encounterLine";
import {
  discardTodayEpisode, loadToday, pendingTodayEpisode, prepareTodayGrade, retryTodayEpisode, saveTodayGrade,
  todayScope, type TodayGrade, type TodayPool,
  prepareTodayRemoval, saveTodayRemoval, type TodayRemoval,
} from "../lib/todayReviewClient";
import type { ReviewDirection } from "../lib/types";
import PageHeader from "./PageHeader";
import TodayReviewCard, { todayButton, todayPrimaryButton } from "./TodayReviewCard";

export default function TodayReview({ onBack, onMode }: { onBack: () => void; onMode?: (mode: "watching" | "words" | "immersion") => void }) {
  useSyncExternalStore(subscribeKnowledge, knowledgeRevision);
  const scope = todayScope();
  const lang = useAppLang();
  if (!scope) return <div className="p-6"><p>Sign in to start Today.</p><button className={todayButton} onClick={onBack}>Back to Review</button></div>;
  return <TodaySession key={`${scope}:${lang}`} scope={scope} lang={lang} onBack={onBack} onMode={onMode} />;
}

function TodaySession({ scope, lang, onBack, onMode }: { scope: string; lang: string; onBack: () => void; onMode?: (mode: "watching" | "words" | "immersion") => void }) {
  const [pool, setPool] = useState<TodayPool | null>(null);
  const [direction, setDirection] = useState<ReviewDirection>("comprehension");
  const [episodeId, setEpisodeId] = useState("");
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [session, setSession] = useState<{ prompts: TodayPrompt[]; pos: number; reviewed: number; skipped: number; removed: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [notice, setNotice] = useState("");
  const inFlight = useRef(false);
  const pending = useRef<TodayGrade | null>(null);
  const pendingRemoval = useRef<TodayRemoval | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    setLoading(true); setError(""); setPool(null); setEpisodeId("");
    setReceiptError(false);
    try { setReceipt(!!pendingTodayEpisode(scope)); }
    catch { setReceipt(false); setReceiptError(true); setError("A pending episode grade could not be read. Vocabulary review is still available."); }
    const accept = (result: TodayPool) => {
      if (current) {
        setPool(result); setLoading(false);
        setEpisodeId(id => id ? episodeKey(id, result.library) : "");
      }
    };
    void loadToday(scope, lang, direction, accept, limit).then(accept)
      .catch(e => { if (current) setError(e instanceof Error ? e.message : "Today could not load."); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [scope, lang, direction, limit, revision]);
  const options = useMemo(() => pool ? todayEpisodes(pool.cards, pool.items, lang, pool.library) : [], [pool, lang]);
  const prompts = useMemo(() => pool ? composeToday(pool.cards, receiptError ? [] : pool.items, {
    lang, now: Date.now(), limit, episodeId: episodeId || undefined, pendingWords: pool.pendingWords, knownWords: pool.knownWords, library: pool.library,
  }) : [], [pool, lang, limit, episodeId, receiptError]);
  const item = session?.prompts[session.pos];
  const sidecars = useMemo(() => new SidecarCache(pool?.library ?? []), [pool?.library]);
  const locked = !!pending.current || !!pendingRemoval.current;
  const current = () => alive.current && todayScope() === scope;
  async function grade(rating: number) {
    if (!item || inFlight.current || pendingRemoval.current) return;
    try { pending.current ??= prepareTodayGrade(scope, item, rating); }
    catch (e) { setError((e as Error).message); return; }
    inFlight.current = true; setBusy(true); setError("");
    try {
      const outcome = await saveTodayGrade(pending.current);
      if (!current()) return;
      pending.current = null; setReceipt(false);
      setNotice(outcome === "queued" ? "Word grade saved on this device for sync."
        : outcome === "saved" ? "Episode grade saved." : "Episode schedule changed. No new grade was sent.");
      setSession(s => s ? { ...s, prompts: repeatTodayWord(s.prompts, s.pos, rating), pos: s.pos + 1,
        reviewed: s.reviewed + (outcome === "superseded" ? 0 : 1), skipped: s.skipped + (outcome === "superseded" ? 1 : 0) } : null);
    } catch {
      if (current()) setError("We could not confirm this grade was saved. Retry saving the same grade before continuing.");
    } finally {
      inFlight.current = false;
      if (current()) setBusy(false);
    }
  }
  async function remove() {
    if (!item || inFlight.current || pending.current) return;
    try { pendingRemoval.current ??= prepareTodayRemoval(scope, item); }
    catch (e) { setError((e as Error).message); return; }
    inFlight.current = true; setBusy(true); setError("");
    try {
      const outcome = await saveTodayRemoval(pendingRemoval.current);
      if (!current()) return;
      pendingRemoval.current = null;
      setNotice(outcome === "queued" ? "Marked known on this device; waiting to sync. Removed from Today."
        : "Marked known and removed from Today. Past reviews are kept.");
      setSession(s => s ? { ...s, prompts: removeTodayTarget(s.prompts, s.pos), pos: s.pos + 1, removed: s.removed + 1 } : null);
    } catch {
      if (current()) setError("We could not confirm removal. Retry to save the same known action before continuing.");
    } finally { inFlight.current = false; if (current()) setBusy(false); }
  }
  async function recover() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      const outcome = await retryTodayEpisode(scope);
      if (current()) { setReceipt(false); setNotice(outcome === "saved" ? "Previous episode grade confirmed."
        : "Episode schedule changed. Retry cleared without sending another grade."); setRevision(n => n + 1); }
    } catch {
      if (current()) setError("The previous episode grade could not be confirmed. Reconnect and retry.");
    } finally { inFlight.current = false; if (current()) setBusy(false); }
  }
  function finish() {
    if (pending.current || pendingRemoval.current || inFlight.current) return;
    setSession(null); setRevision(n => n + 1);
  }
  function discard() {
    try {
      discardTodayEpisode(scope);
      pending.current = null;
      setReceipt(false); setReceiptError(false); setConfirmDiscard(false); setError("");
      setSession(null); setRevision(n => n + 1);
      setNotice("Retry stopped. Any grade already saved on the server remains in your history.");
    } catch { setError("This device could not clear the retry. Vocabulary review remains available after reopening Today."); }
  }
  return <div className="mx-auto flex max-w-3xl flex-col gap-5 p-4 md:p-6">
    <PageHeader title="Today" subtitle="Preview · shared review" />
    <button className={`${todayButton} self-start`} disabled={busy || locked} onClick={onBack}>Back to Review</button>
    {onMode && <nav aria-label="Other review modes" className="space-y-2">
      <p className="text-sm text-muted">Your existing review modes are still available{session ? ". Switching modes ends this session and keeps saved reviews." : ":"}</p>
      <div className="flex flex-wrap gap-2">
        <button className={todayButton} disabled={busy || locked} onClick={() => onMode("watching")}>Review by episode</button>
        <button className={todayButton} disabled={busy || locked} onClick={() => onMode("words")}>Flashcards</button>
        <button className={todayButton} disabled={busy || locked} onClick={() => onMode("immersion")}>Keep the language close</button>
      </div>
    </nav>}
    {!session && <p className="text-sm text-muted">Priority vocabulary and due episode items in one session. Vocabulary includes some words not yet due. Your existing review history is used; Anki stays separate.</p>}
    {notice && <p role="status" className="text-sm text-muted">{notice}</p>}
    {error && <p role="alert" className="rounded-xl border border-border p-3 text-sm">{error}</p>}
    {pending.current && !busy && <button className={todayButton} onClick={() => void grade(pending.current!.rating)}>Retry saving grade</button>}
    {pendingRemoval.current && !busy && <div className="space-y-2">
      <button className={todayButton} onClick={() => void remove()}>Retry removal</button>
      <p className="text-sm text-muted">You can stop retrying and end this session. If removal already reached the server, stopping will not undo it.</p>
      <button className={todayButton} onClick={() => {
        pendingRemoval.current = null; setError(""); setSession(null); setRevision(n => n + 1);
        setNotice("Removal retry stopped. Any saved knowledge and review history are kept.");
      }}>Stop retrying removal</button>
    </div>}
    {(receipt || receiptError || pending.current?.prompt.owner === "episode") && !busy && <div className="space-y-2">
      {!confirmDiscard ? <button className={todayButton} onClick={() => setConfirmDiscard(true)}>Stop retrying this episode grade</button> : <>
        <p className="text-sm text-muted">This removes only the local retry. The grade may already be saved; existing history will not be undone.</p>
        <button className={todayButton} onClick={discard}>Confirm stop retrying</button>
        <button className={todayButton} onClick={() => setConfirmDiscard(false)}>Keep retry</button>
      </>}
    </div>}
    {receipt && !session && <div className="space-y-2 rounded-xl border border-border p-4">
      <p>A previous episode grade is awaiting confirmation. Resolve it before starting another session.</p>
      <button className={todayButton} disabled={busy} onClick={() => void recover()}>Retry previous grade</button>
    </div>}
    {!session ? <>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="space-y-2"><span className="block text-sm">Practice</span>
          <select className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-surface p-3 text-base" value={direction}
            disabled={busy || receipt} onChange={e => setDirection(e.target.value as ReviewDirection)}>
            <option value="comprehension">Understanding</option><option value="production">Producing words</option>
          </select>
        </label>
        <label className="space-y-2"><span className="block text-sm">Episode</span>
          <select className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-surface p-3 text-base" value={episodeId}
            disabled={loading || busy || receipt} onChange={e => setEpisodeId(e.target.value)}>
            <option value="">All episodes and sources</option>{options.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
          </select>
        </label>
        <label className="space-y-2"><span className="block text-sm">Starting cards</span>
          <select className="min-h-11 w-full min-w-0 rounded-xl border border-border bg-surface p-3 text-base" value={limit}
            onChange={e => setLimit(Number(e.target.value))}>{[10, 20, 40].map(n => <option key={n}>{n}</option>)}</select>
        </label>
      </div>
      {direction === "production" && <p className="text-sm text-muted">Production uses your existing vocabulary production history. Episode listening grades remain separate.</p>}
      {pool?.warnings.map(w => <p key={w} role="status" className="text-sm text-muted">{w}</p>)}
      {!!pool?.loadingSources?.length && <p role="status" className="text-sm text-muted">
        Still loading: {pool.loadingSources.join(", ")}. You can start with the available items.
      </p>}
      {loading ? <p role="status">Loading your review batch…</p> :
        <p>{prompts.length ? `${prompts.length} prompts in this batch` : "No prompts available for this selection."}</p>}
      <div className="flex flex-wrap gap-3">
        <button className={todayPrimaryButton} disabled={loading || busy || receipt || !prompts.length}
          onClick={() => { setSession({ prompts, pos: 0, reviewed: 0, skipped: 0, removed: 0 }); setError(""); setNotice(""); }}>
          Start review
        </button>
        <button className={todayButton} disabled={loading || busy} onClick={() => setRevision(n => n + 1)}>Refresh</button>
      </div>
      <p className="text-xs text-muted">Words with several meanings have separate grades after one recall. Again brings a word back later in the session. You can finish at any time.</p>
      <p className="text-xs text-muted">Matching targets appear once per batch. Other matching items keep their own schedules for a later session.</p>
      <p className="text-xs text-muted">Episode grades need a connection. Word grades use the existing offline sync queue. This preview does not merge schedules or add saved bookmarks to review.</p>
    </> : item ? <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted">Prompt {session.pos + 1} of {session.prompts.length} · {session.reviewed} reviewed</p>
        <button className={todayButton} disabled={busy || locked} onClick={finish}>Finish session</button>
      </div>
      <TodayReviewCard key={`${session.pos}:${item.id}`} prompt={item} scope={scope} busy={busy} locked={locked} sidecars={sidecars}
        onGrade={rating => void grade(rating)}
        onRemove={() => void remove()} />
    </> : <div className="space-y-4 rounded-card border border-border bg-surface p-6">
      <h2 className="text-xl font-medium">Session complete</h2>
      <p>{session.reviewed} reviewed · {session.removed} removed{session.skipped ? ` · ${session.skipped} superseded` : ""}</p>
      <p className="text-sm text-muted">Each grade went to its existing review history. Removed targets are marked known; their past reviews are kept.</p>
      <button className={todayButton} onClick={finish}>Back to Today</button>
    </div>}
  </div>;
}
