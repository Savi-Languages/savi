import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAppLang } from "../lib/appLang";
import { knowledgeRevision, subscribeKnowledge } from "../lib/knowledgeChanges";
import { composeToday, episodeKey, repeatTodayWord, removeTodayTarget, todayShows, type TodayPrompt } from "../lib/todayReview";
import { SidecarCache } from "../lib/encounterLine";
import { TodayAudioCache } from "../lib/todayAudio";
import {
  discardTodayEpisode, loadToday, pendingTodayEpisode, prepareTodayGrade, retryTodayEpisode, saveTodayGrade,
  todayScope, type TodayGrade, type TodayPool,
  prepareTodayRemoval, saveTodayRemoval, type TodayRemoval,
} from "../lib/todayReviewClient";
import Icon from "./Icon";
import "../todayReview.css";
import TodayReviewCard, { todayButton, todayPrimaryButton } from "./TodayReviewCard";

export default function TodayReview({ onBack, onMode }: { onBack: () => void; onMode?: (mode: "watching" | "words") => void }) {
  useSyncExternalStore(subscribeKnowledge, knowledgeRevision);
  const scope = todayScope();
  const lang = useAppLang();
  if (!scope) return <div className="p-6"><p>Sign in to start Today.</p><button className={todayButton} onClick={onBack}>Back to Review</button></div>;
  return <TodaySession key={`${scope}:${lang}`} scope={scope} lang={lang} onBack={onBack} onMode={onMode} />;
}

function TodaySession({ scope, lang, onBack, onMode }: { scope: string; lang: string; onBack: () => void; onMode?: (mode: "watching" | "words") => void }) {
  const [pool, setPool] = useState<TodayPool | null>(null);
  const [episodeId, setEpisodeId] = useState("");
  const [showId, setShowId] = useState("");
  const [limit, setLimit] = useState(20);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [session, setSession] = useState<{ prompts: TodayPrompt[]; pos: number; reviewed: number; skipped: number; removed: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState(false);
  const [receiptError, setReceiptError] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [notice, setNotice] = useState<{ text: string; important?: boolean } | null>(null);
  const pageStart = useRef<HTMLDivElement>(null);
  const studyStart = useRef<HTMLElement>(null);
  const inFlight = useRef(false);
  const pending = useRef<TodayGrade | null>(null);
  const pendingRemoval = useRef<TodayRemoval | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    let current = true;
    setLoading(true); setError(""); setPool(null);
    setReceiptError(false);
    try { setReceipt(!!pendingTodayEpisode(scope)); }
    catch { setReceipt(false); setReceiptError(true); setError("A pending episode grade could not be read. Vocabulary review is still available."); }
    const accept = (result: TodayPool) => {
      if (current) {
        setPool(result); setLoading(false);
        setEpisodeId(id => id ? episodeKey(id, result.library) : "");
      }
    };
    void loadToday(scope, lang, "comprehension", accept, limit).then(accept)
      .catch(e => { if (current) setError(e instanceof Error ? e.message : "Today could not load."); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [scope, lang, limit, revision]);
  const shows = useMemo(() => pool ? todayShows(pool.cards, pool.items, lang, pool.library) : [], [pool, lang]);
  const selectedShow = shows.find(show => show.id === showId);
  const catalogLoading = loading || !!pool?.loadingSources?.includes("Recording details");
  const selectionLoading = loading || (!!showId && catalogLoading);
  const prompts = useMemo(() => pool ? composeToday(pool.cards, receiptError ? [] : pool.items, {
    lang, now: Date.now(), limit, episodeIds: showId ? new Set(selectedShow?.episodes
      .filter(ep => !episodeId || ep.id === episodeId).flatMap(ep => ep.sourceIds ?? [ep.id]) ?? []) : undefined,
    pendingWords: pool.pendingWords, knownWords: pool.knownWords, library: pool.library,
  }) : [], [pool, lang, limit, showId, selectedShow, episodeId, receiptError]);
  const item = session?.prompts[session.pos];
  useEffect(() => {
    if (!session) return;
    const start = studyStart.current ?? pageStart.current;
    start?.scrollIntoView?.({ block: "start" });
    start?.focus({ preventScroll: true });
  }, [session?.pos]);
  const readyCards = prompts.filter(p => p.owner === "episode" || !p.continueRevealed);
  const wordCount = readyCards.filter(p => p.owner === "word").length;
  const episodeCount = readyCards.length - wordCount;
  const sidecars = useMemo(() => new SidecarCache(pool?.library ?? []), [pool?.library]);
  const clips = useMemo(() => new TodayAudioCache(scope, () => alive.current && todayScope() === scope), [scope]);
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
      setNotice({ text: outcome === "queued" ? "Word grade saved on this device for sync."
        : outcome === "saved" ? "Episode grade saved." : "Episode schedule changed. No new grade was sent.", important: outcome === "superseded" });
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
      setNotice({ text: outcome === "queued" ? "Marked known on this device; waiting to sync. Removed from Today."
        : "Marked known and removed from Today. Past reviews are kept." });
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
      if (current()) { setReceipt(false); setNotice({ text: outcome === "saved" ? "Previous episode grade confirmed."
        : "Episode schedule changed. Retry cleared without sending another grade.", important: true }); setRevision(n => n + 1); }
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
      setNotice({ text: "Retry stopped. Any grade already saved on the server remains in your history.", important: true });
    } catch { setError("This device could not clear the retry. Vocabulary review remains available after reopening Today."); }
  }
  return <div ref={pageStart} tabIndex={session ? -1 : undefined} className={`today-page${session ? " today-study" : ""}`}>
    {!session && <header className="today-heading">
      <button className="today-back" disabled={busy || locked} onClick={onBack}>
        <Icon name="chevron-left" size={16} />Back to Review
      </button>
      <div className="today-title-row"><h1>Today</h1><span className="today-preview">Preview</span></div>
      <p>Keep what you learn within reach.</p>
    </header>}
    {session && <h1 className="sr-only">Review session</h1>}
    {session && item && <section ref={studyStart} tabIndex={-1} className="today-session-progress" aria-label="Session progress">
      <div>
        <p aria-label={`Prompt ${session.pos + 1} of ${session.prompts.length}`}><strong>{session.pos + 1}</strong><span aria-hidden="true"> / </span>{session.prompts.length}</p>
        <button className="today-finish" disabled={busy || locked} onClick={finish}>Finish session<Icon name="x" size={15} /></button>
      </div>
      <progress aria-label="Prompts completed" max={session.prompts.length} value={session.pos} />
    </section>}
    {session && !item && <button className="today-back" onClick={onBack}><Icon name="chevron-left" size={16} />Back to Review</button>}
    {notice && <p role="status" aria-atomic="true" className={session && !notice.important ? "sr-only" : "today-notice"}>
      <Icon name="check" size={16} />{notice.text}
    </p>}
    {error && <p role="alert" className="today-alert"><Icon name="warning" size={18} />{error}</p>}
    {pending.current && !busy && <button className={todayButton} onClick={() => void grade(pending.current!.rating)}>Retry saving grade</button>}
    {pendingRemoval.current && !busy && <div className="today-recovery">
      <button className={todayButton} onClick={() => void remove()}>Retry removal</button>
      <p>You can stop retrying and end this session. If removal already reached the server, stopping will not undo it.</p>
      <button className={todayButton} onClick={() => {
        pendingRemoval.current = null; setError(""); setSession(null); setRevision(n => n + 1);
        setNotice({ text: "Removal retry stopped. Any saved knowledge and review history are kept.", important: true });
      }}>Stop retrying removal</button>
    </div>}
    {(receipt || receiptError || pending.current?.prompt.owner === "episode") && !busy && <div className="today-recovery">
      {!confirmDiscard ? <button className={todayButton} onClick={() => setConfirmDiscard(true)}>Stop retrying this episode grade</button> : <>
        <p>This removes only the local retry. The grade may already be saved; existing history will not be undone.</p>
        <button className={todayButton} onClick={discard}>Confirm stop retrying</button>
        <button className={todayButton} onClick={() => setConfirmDiscard(false)}>Keep retry</button>
      </>}
    </div>}
    {receipt && !session && <div className="today-recovery">
      <p>A previous episode grade is awaiting confirmation. Resolve it before starting another session.</p>
      <button className={todayButton} disabled={busy} onClick={() => void recover()}>Retry previous grade</button>
    </div>}
    {!session ? <>
      <section className="today-ready" aria-label="Your next session">
        <div className="today-ready-top">
          <div>
            <p className="today-eyebrow">Your next session</p>
            <div className="today-ready-count"><strong>{selectionLoading ? "—" : readyCards.length}</strong><span>{readyCards.length === 1 ? "card" : "cards"}<br />available now</span></div>
            <p className="today-ready-caption">A little practice with words and moments you’ve met.</p>
          </div>
          <div className="today-mix" aria-label="Session mix">
            <div><span className="today-mix-icon"><Icon name="cards" size={20} /></span><span>Vocabulary</span><strong>{selectionLoading ? "—" : wordCount}</strong></div>
            <div><span className="today-mix-icon episode"><Icon name="captions" size={20} /></span><span>Due episode items</span><strong>{selectionLoading ? "—" : episodeCount}</strong></div>
          </div>
        </div>
        <div className="today-options">
          <label className="today-source"><span>Show</span>
            <select className="savi-select" value={showId} disabled={catalogLoading || busy || receipt} onChange={e => {
              setShowId(e.target.value); setEpisodeId("");
            }}>
              <option value="">{catalogLoading ? "Loading shows…" : "All shows and sources"}</option>
              {showId && !selectedShow && <option value={showId}>Selected show unavailable</option>}
              {shows.map(show => <option key={show.id} value={show.id}>{show.label}</option>)}
            </select>
          </label>
          <label className="today-source"><span>Episode</span>
            <select className="savi-select" value={episodeId} disabled={!selectedShow || catalogLoading || busy || receipt} onChange={e => setEpisodeId(e.target.value)}>
              <option value="">{showId ? "All episodes in this show" : "Choose a show first"}</option>
              {episodeId && !selectedShow?.episodes.some(ep => ep.id === episodeId) && <option value={episodeId}>Selected episode unavailable</option>}
              {selectedShow?.episodes.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}
            </select>
          </label>
          <fieldset className="today-size"><legend>Starting cards</legend>
            <div className="today-segments">
              {[10, 20, 40].map(n => <label key={n}><input type="radio" name="today-size" value={n} checked={limit === n}
                disabled={busy || receipt} onChange={() => setLimit(n)} /><span>{n}</span></label>)}
            </div>
          </fieldset>
          <p className="today-source-hint">Browse your library by show, then episode. Choices include episodes with no cards in this batch.</p>
        </div>
        <div className="today-start-row">
          <div className="today-start-info" role="status">
            {selectionLoading ? <p>Loading your review batch…</p> : <p>{prompts.length ? `${prompts.length} ${prompts.length === 1 ? "prompt" : "prompts"} in this batch` : showId ? "No matching review cards in this batch." : "No prompts available for this selection."}</p>}
            <span>Recall first. Reveal, then rate.</span>
          </div>
          <div className="today-start-actions">
            <button className="today-refresh" disabled={loading || busy} onClick={() => setRevision(n => n + 1)}>Refresh</button>
            <button className={`${todayPrimaryButton} today-start`} disabled={selectionLoading || busy || receipt || !prompts.length}
              onClick={() => { setSession({ prompts, pos: 0, reviewed: 0, skipped: 0, removed: 0 }); setError(""); setNotice(null); }}>
              Start review<Icon name="chevron-right" size={18} />
            </button>
          </div>
        </div>
      </section>
      {(!!pool?.warnings.length || !!pool?.loadingSources?.length) && <div className="today-source-status">
        {pool?.warnings.map(w => <p key={w} role="status">{w}</p>)}
        {!!pool?.loadingSources?.length && <p role="status">Still loading: {pool.loadingSources.join(", ")}. You can start with the available items.</p>}
      </div>}
      {onMode && <ReviewModes onMode={onMode} disabled={busy || locked} />}
      <details className="today-explainer">
        <summary>How Today works</summary>
        <div>
          <p>Today combines priority vocabulary with due episode items. Some vocabulary may not be due yet. A card with several meanings has separate prompts after one recall; Again brings a word back later in the session.</p>
          <p>Matching targets appear once per batch. Your existing schedules and review history are kept, and Anki stays separate. Saved bookmarks are not automatically added to review.</p>
          <p>Episode grades need a connection. Word grades save on this device and sync when connected. You can finish at any time.</p>
        </div>
      </details>
    </> : item ? <>
      <TodayReviewCard key={`${session.pos}:${item.id}`} prompt={item} scope={scope} busy={busy} locked={locked} sidecars={sidecars} clips={clips}
        onGrade={rating => void grade(rating)} onRemove={() => void remove()} />
    </> : <section className="today-complete">
      <span className="today-complete-icon"><Icon name="check" size={30} /></span>
      <p className="today-eyebrow">A moment well spent</p>
      <h2>Session complete</h2>
      <p>{session.reviewed} reviewed · {session.removed} removed{session.skipped ? ` · ${session.skipped} superseded` : ""}</p>
      <p className="today-complete-caption">Your saved reviews stay in your history. Removed targets are marked known.</p>
      <button className={todayPrimaryButton} onClick={finish}>Back to Today<Icon name="chevron-right" size={18} /></button>
    </section>}
  </div>;
}

function ReviewModes({ onMode, disabled }: {
  onMode: (mode: "watching" | "words") => void; disabled: boolean;
}) {
  const modes = [
    { id: "watching", title: "Review by episode", detail: "Return to a specific story.", icon: "captions" },
    { id: "words", title: "Flashcards", detail: "Your familiar word practice.", icon: "cards" },
  ] as const;
  return <nav className="today-modes" aria-label="Other review modes">
    <div className="today-modes-heading"><h2>More ways to review</h2><span>Your original modes</span></div>
    <div className="today-mode-links">{modes.map(mode => <button key={mode.id} disabled={disabled} onClick={() => onMode(mode.id)}>
      <Icon name={mode.icon} size={20} /><span><strong>{mode.title}</strong><small>{mode.detail}</small></span>
      <Icon name="chevron-right" size={16} />
    </button>)}</div>
  </nav>;
}
