import { useEffect, useRef, useState } from "react";
import { api, queue, drainSoon } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { targetPreparationError } from "../lib/targetErrors";
import {
  mediaKey,
  readIdentity,
  resolveIdentity,
  saveIdentity,
  type MediaIdentity,
} from "../lib/mediaIdentity";
import {
  episodeTargetsPath,
  type TargetResponse,
  type TargetWord,
} from "../lib/targets";
import { accountSubject, optionalAccountSubject } from "../lib/accountSubject";
import { targetAction, type TargetDecision } from "../lib/targets";
import {
  readTargetWordsCache,
  writeTargetWordsCache,
} from "../lib/targetWordsCache";
import MediaIdentityPicker from "./MediaIdentityPicker";
import FaultNotice from "./FaultNotice";

interface Props {
  source: string;
  title: string;
  lang: string;
  playing?: boolean;
  onTargets?(targets: TargetWord[]): void;
}
export default function TargetWordsPanel({
  source,
  title,
  lang,
  playing = false,
  onTargets,
}: Props) {
  const [identity, setIdentity] = useState<MediaIdentity | null>(null);
  const [result, setResult] = useState<TargetResponse | null>(null);
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const deciding = useRef(false);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const resultFor = useRef<{ account: string; episode: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);
  const [notice, setNotice] = useState("");
  const [matching, setMatching] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const revision = useRef(0);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const callback = useRef(onTargets);
  callback.current = onTargets;
  useEffect(() => {
    revision.current++;
    setBusy(false);
    setIdentity(null);
    setResult(null);
    setAccepted(new Set());
    resultFor.current = null;
    setError(null);
    setNotice("");
    setMatching(false);
    callback.current?.([]);
    return () => {
      revision.current++;
    };
  }, [source, lang]);
  const selectResult = (account: string, media: MediaIdentity) => {
    const episode = mediaKey(media);
    if (
      resultFor.current?.account !== account ||
      resultFor.current.episode !== episode
    ) {
      resultFor.current = { account, episode };
      setAccepted(new Set());
    }
  };
  const prepare = async (chosen?: MediaIdentity, automatic = false) => {
    if (playingRef.current) return;
    const generation = ++revision.current;
    const accountToken = api.token;
    const stale = () =>
      generation !== revision.current ||
      api.token !== accountToken ||
      playingRef.current;
    const guardedApi = {
      getJson<T>(path: string): Promise<T> {
        if (stale())
          return Promise.reject(
            new Error("Episode or account changed. Prepare again."),
          );
        return api.getJson<T>(path);
      },
      putSetting: (...args: Parameters<typeof api.putSetting>) => {
        if (stale())
          return Promise.reject(
            new Error("Episode or account changed. Prepare again."),
          );
        return api.putSetting(...args);
      },
    };
    setBusy(true);
    setError(null);
    setNotice("");
    let usedCachedResult = false;
    try {
      const settings = (await api.getSettings()).settings;
      if (stale()) return;
      let media =
        chosen ??
        identity ??
        (await readIdentity(settings, source)) ??
        (await resolveIdentity(guardedApi, title));
      if (stale()) return;
      if (!media || media.mediaType !== "tv") {
        if (!automatic) setMatching(true);
        return;
      }
      if (chosen) {
        media = await saveIdentity(guardedApi, source, chosen);
        if (stale()) return;
        setResult(null);
        callback.current?.([]);
      }
      if (stale()) return;
      setIdentity(media);
      setMatching(false);
      const account = accountSubject(accountToken);
      const cached = readTargetWordsCache(account, media, lang);
      if (cached) {
        usedCachedResult = true;
        selectResult(account, media);
        setResult(cached.response);
        callback.current?.(cached.response.targets);
        // Keep the cached list visible while the request below verifies whether
        // the learner's profile/deck changed on this or another device.
        setBusy(false);
      }
      const pendingBefore = await queue.pendingTargetDismissals(
        account,
        lang,
        media.tmdbId,
      );
      if (stale()) return;
      const response = await guardedApi.getJson<TargetResponse>(
        episodeTargetsPath(media, lang),
      );
      // Playback pins its current list, even if this request began while
      // paused.
      if (stale()) return;
      const pendingAfter = await queue.pendingTargetDismissals(
        accountSubject(accountToken),
        lang,
        media.tmdbId,
      );
      if (stale()) return;
      response.targets = response.targets.filter(
        (target) =>
          !pendingBefore.has(target.lemma) && !pendingAfter.has(target.lemma),
      );
      writeTargetWordsCache(account, media, lang, response);
      selectResult(account, media);
      setResult(response);
      callback.current?.(response.targets);
    } catch (e) {
      if (!stale() && !automatic) {
        // Not a fault: the saved list is on screen and nothing was lost.
        if (usedCachedResult) {
          setNotice(
            "Showing the saved list. It will refresh when you are back online.",
          );
        } else setError(targetPreparationError(e));
      }
    } finally {
      if (generation === revision.current) setBusy(false);
    }
  };
  useEffect(() => {
    void prepare(undefined, true);
  }, [source, lang]);
  const decide = async (lemma: string, kind: TargetDecision) => {
    if (!identity || !result || deciding.current) return;
    deciding.current = true;
    setDecisionBusy(true);
    const generation = ++revision.current;
    setBusy(false);
    try {
      const account = accountSubject(api.token);
      if (account !== resultFor.current?.account)
        throw new Error("Account changed. Prepare target words again.");
      await queue.enqueue("targetFeedback", {
        account,
        actions: [targetAction(identity, lang, lemma, kind)],
      });
      if (
        generation !== revision.current ||
        accountSubject(api.token) !== account
      )
        return;
      if (kind === "target_accepted")
        setAccepted((previous) => new Set([...previous, lemma]));
      else {
        const targets = result.targets.filter((t) => t.lemma !== lemma);
        const next = { ...result, targets };
        setResult(next);
        writeTargetWordsCache(account, identity, lang, next);
        callback.current?.(targets);
      }
      drainSoon();
    } catch (e) {
      if (generation === revision.current)
        setError(
          toSaviError(e, {
            component: "ui.targetWordsPanel",
            code: "save_failed",
          }),
        );
    } finally {
      deciding.current = false;
      setDecisionBusy(false);
    }
  };
  const playbackAccepted = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!playing || !result || !identity) return;
    const scope = resultFor.current;
    const snapshot = JSON.stringify([
      source,
      lang,
      scope,
      result.profileHash,
      result.deckVersion,
    ]);
    if (playbackAccepted.current.has(snapshot)) return;
    let account: string;
    try {
      account = accountSubject(api.token);
    } catch {
      return;
    }
    if (account !== scope?.account) return;
    playbackAccepted.current.add(snapshot);
    const actions = result.targets
      .filter((target) => !accepted.has(target.lemma))
      .map((target) =>
        targetAction(identity, lang, target.lemma, "target_accepted"),
      );
    if (!actions.length) return;
    void queue
      .enqueue("targetFeedback", { account, actions })
      .then(() => {
        if (
          resultFor.current === scope &&
          optionalAccountSubject(api.token) === account
        )
          setAccepted(
            (prior) => new Set([...prior, ...actions.map((a) => a.lemma)]),
          );
        drainSoon();
      })
      .catch((e) => {
        playbackAccepted.current.delete(snapshot);
        if (
          resultFor.current !== scope ||
          optionalAccountSubject(api.token) !== account
        )
          return;
        setError(
          toSaviError(e, {
            component: "ui.targetWordsPanel",
            code: "save_failed",
          }),
        );
      });
  }, [playing, result, identity, lang, accepted, source]);
  return (
    <section
      className={
        "mb-4 min-w-0 [overflow-wrap:anywhere] rounded-card border " +
        "border-border bg-surface p-4"
      }
      aria-label="Target words"
    >
      <button
        type="button"
        className={
          "flex min-h-11 w-full items-center justify-between gap-2 text-left " +
          "font-medium"
        }
        aria-expanded={!collapsed}
        aria-controls="target-words-details"
        onClick={() => setCollapsed((value) => !value)}
      >
        <span>Words to listen for</span>
        <span aria-hidden="true" className="text-muted">
          {collapsed ? "⌄" : "⌃"}
        </span>
      </button>
      {collapsed ? (
        <p className="text-sm text-muted">
          A short personalized list from this episode’s subtitles and your
          learning history.
        </p>
      ) : (
        <div id="target-words-details">
          <p className="text-sm text-muted">
            Savi compares this episode’s subtitle vocabulary with words you
            already know, are learning, or have dismissed, then suggests a short
            list worth noticing. It never changes playback.
          </p>
          <div className="mt-2">
            <button
              type="button"
              className="min-h-11 text-sm text-accent disabled:opacity-50"
              disabled={busy || playing}
              onClick={() => void prepare()}
            >
              {busy
                ? "Preparing…"
                : result
                  ? "Refresh words"
                  : "Prepare target words"}
            </button>
          </div>
          {playing && (
            <p className="mt-2 text-xs text-muted">
              This list stays fixed during playback. Pause to prepare or refresh
              it.
            </p>
          )}
          {error && (
            <div>
              <FaultNotice fault={error} tone="muted" />
              <p className="text-xs text-muted">Playback is still available.</p>
            </div>
          )}
          {notice && (
            <p className="mt-2 text-sm text-muted" role="status">
              {notice}
            </p>
          )}
          {matching && !playing && (
            <MediaIdentityPicker
              tvOnly
              initialTitle={title}
              onChoose={(media) => void prepare(media)}
              onCancel={() => setMatching(false)}
            />
          )}
          {identity && (
            <p className="mt-2 text-xs text-muted">
              {identity.title} · S{identity.season}E{identity.episode}
              {!playing && (
                <button
                  type="button"
                  disabled={busy}
                  className="ml-3 min-h-11 text-accent"
                  onClick={() => setMatching(true)}
                >
                  Change episode
                </button>
              )}
            </p>
          )}
          {result && (
            <>
              <p className="mt-2 text-xs text-muted">
                {result.targets.length}{" "}
                {result.targets.length === 1 ? "word" : "words"} ·{" "}
                {result.source === "ai"
                  ? "Context checked"
                  : "Ranked by expected comprehension"}
                . Subtitle examples and timings may differ from your track.
              </p>
              {result.targets.length === 0 && (
                <p className="mt-3 text-sm">
                  No useful new targets were found for this episode.
                </p>
              )}
              <ul className="mt-3 divide-y divide-border">
                {result.targets.map((target) => (
                  <li key={target.lemma} className="py-3">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <strong>{target.lemma}</strong>
                      {target.reading && target.reading !== target.lemma && (
                        <span className="text-sm text-muted">
                          {target.reading}
                        </span>
                      )}
                      <span className="text-xs text-muted">
                        {target.count}×
                      </span>
                    </div>
                    <p className="text-sm">
                      {target.gloss ?? "Gloss unavailable"}
                    </p>
                    <p className="mt-1 text-xs text-muted">{target.reason}</p>
                    <p className="mt-1 text-sm text-muted">
                      {target.exampleCue}
                    </p>
                    <div
                      className={"mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs"}
                    >
                      <button
                        className="min-h-11 text-accent"
                        disabled={decisionBusy || accepted.has(target.lemma)}
                        onClick={() =>
                          void decide(target.lemma, "target_accepted")
                        }
                      >
                        {accepted.has(target.lemma)
                          ? "Listening for this"
                          : "Listen for this"}
                      </button>
                      <button
                        disabled={decisionBusy}
                        className="min-h-11 text-muted"
                        onClick={() =>
                          void decide(target.lemma, "target_dismissed_known")
                        }
                      >
                        I know this
                      </button>
                      <button
                        disabled={decisionBusy}
                        className="min-h-11 text-muted"
                        onClick={() =>
                          void decide(target.lemma, "target_dismissed_not_this")
                        }
                      >
                        Not for this show
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}
