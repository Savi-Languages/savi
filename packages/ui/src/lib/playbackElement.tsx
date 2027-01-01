import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type AudioHTMLAttributes,
} from "react";
/** `artist` names the show on the lock screen; `durationMs` is the catalog
 *  duration a native engine falls back to when the container declares none
 *  (our fragmented-MP4 captures carry no mehd box). */
export interface HeardCue {
  index: number;
  startMs: number;
  endMs: number;
  text: string;
  durationMs?: number;
}
export interface PlaybackMediaInfo {
  title: string;
  artist?: string;
  artworkUrl?: string;
  durationMs?: number;
  lineStartsMs: number[];
  episodeId?: string;
  // Android needs the queue intent before the next file is available.
  hasSuccessor?: boolean;
  lang?: string;
  heardCues?: HeardCue[];
}
let nativeHeard = false;
export function configureNativeHeard(enabled: boolean): void {
  nativeHeard = enabled;
}
export function hasNativeHeard(): boolean {
  return nativeHeard;
}
export function ownsNativeHeard(audio: HTMLAudioElement | null): boolean {
  return (
    nativeHeard &&
    (
      audio as (HTMLAudioElement & { ownsHeard?: () => boolean }) | null
    )?.ownsHeard?.() === true
  );
}
/** Match the existing latest-starting subtitle rule for overlapping cues. */
export function playbackHeardCues(lines: HeardCue[]): HeardCue[] {
  return lines
    .map((line, i) => ({
      index: line.index,
      startMs: line.startMs,
      text: line.text,
      endMs: Math.min(line.endMs, lines[i + 1]?.startMs ?? Infinity),
      durationMs: line.endMs - line.startMs,
    }))
    .filter((line) => line.endMs > line.startMs && line.text.trim().length > 0);
}
let nativeListeningTime = false;
/** Android's durable service owns playing-time sessions, including foreground
 * time. Never run a second JS clock over those same intervals. */
export function configureNativeListeningTime(enabled: boolean): void {
  nativeListeningTime = enabled;
}
export function hasNativeListeningTime(): boolean {
  return nativeListeningTime;
}
export function setPlaybackMediaInfo(
  audio: HTMLAudioElement | null,
  info: PlaybackMediaInfo,
): void {
  (
    audio as
      | (HTMLAudioElement & {
          setMediaInfo?: (info: PlaybackMediaInfo) => void;
        })
      | null
  )?.setMediaInfo?.(info);
}
/** Stage one successor in the native media service. Android can then cross
 * the boundary while its lock screen has frozen the WebView. */
export async function setNextPlayback(
  audio: HTMLAudioElement | null,
  src: string,
  info: PlaybackMediaInfo,
): Promise<void> {
  await (
    audio as
      | (HTMLAudioElement & {
          queueNext?: (src: string, info: PlaybackMediaInfo) => Promise<void>;
        })
      | null
  )?.queueNext?.(src, info);
}
export function playbackResumeCheckpoint(
  audio: HTMLAudioElement | null,
): number | null {
  return (
    (
      audio as
        (HTMLAudioElement & { resumeCheckpointMs?: () => number | null }) | null
    )?.resumeCheckpointMs?.() ?? null
  );
}
export type AudioOptions = {
  startMs?: number;
  endMs?: number;
  /** Beginning of an offline mix cue, even when resuming mid-cue. */
  mixStartMs?: number;
  keepAlive?: boolean;
  resumeOwner?: string;
  resumeEpisodeId?: string;
};
type Factory = (src: string, options?: AudioOptions) => HTMLAudioElement;
let factory: Factory | null = null;
/**
 * Mobile supplies a native media-session-backed element. Other hosts retain
 * HTML audio.
 */
export function configurePlaybackElement(next: Factory | null): void {
  factory = next;
}
export function hasNativePlayback(): boolean {
  return factory !== null;
}
export function createPlaybackAudio(
  src: string,
  options?: AudioOptions,
): HTMLAudioElement {
  return factory ? factory(src, options) : new Audio(src);
}
export function disposePlaybackAudio(audio: HTMLAudioElement | null): void {
  audio?.pause();
  (audio as (HTMLAudioElement & { dispose?: () => void }) | null)?.dispose?.();
}
type PlaybackProps = AudioHTMLAttributes<HTMLAudioElement> & {
  keepAlive?: boolean;
  resumeOwner?: string;
  resumeEpisodeId?: string;
  onTrackChange?(): void;
  onNativeAdopt?(audio: HTMLAudioElement): void;
};
const NativeElement = forwardRef<HTMLAudioElement, PlaybackProps>(
  function NativeElement(
    { keepAlive = false, resumeOwner, resumeEpisodeId, ...props },
    ref,
  ) {
    const [audio] = useState(() =>
      factory!("", {
        keepAlive,
        resumeOwner,
        resumeEpisodeId,
      }),
    );
    (
      audio as HTMLAudioElement & {
        setResumeIdentity?: (owner?: string, episodeId?: string) => void;
      }
    ).setResumeIdentity?.(resumeOwner, resumeEpisodeId);
    const requestedSrc = props.src ? String(props.src) : "";
    const callbacks = useRef(props);
    const [state, setState] = useState({
      playing: false,
      position: 0,
      duration: 0,
      error: false,
    });
    callbacks.current = props;
    useImperativeHandle(ref, () => audio, [audio]);
    useEffect(() => {
      const mapping = {
        play: "onPlay",
        pause: "onPause",
        ended: "onEnded",
        error: "onError",
        loadedmetadata: "onLoadedMetadata",
        durationchange: "onDurationChange",
        timeupdate: "onTimeUpdate",
        trackchange: "onTrackChange",
      } as const;
      const clean = Object.entries(mapping).map(([event, key]) => {
        const listener = () => {
          if (callbacks.current.controls)
            setState({
              playing: !audio.paused,
              position: audio.currentTime,
              duration: audio.duration,
              error: !!audio.error,
            });
          const fn = callbacks.current[key];
          fn?.({ currentTarget: audio, target: audio } as never);
        };
        audio.addEventListener(event, listener);
        return () => audio.removeEventListener(event, listener);
      });
      return () => {
        clean.forEach((c) => c());
        if (!keepAlive) disposePlaybackAudio(audio);
      };
      // Source changes are handled by the effect below. Rebinding this
      // lifecycle to `requestedSrc` used to dispose a Reader audio object when
      // its async native file URI replaced the initial empty src, removing the
      // very state listener that `play()` was waiting on.
    }, [audio, keepAlive]);
    useEffect(() => {
      if (!keepAlive || !requestedSrc) return;
      // The WebView can miss a pause or an entire track change without
      // remounting. Reconcile before the next transport action.
      const onVisible = () => {
        if (document.hidden || audio.src !== requestedSrc || audio.error)
          return;
        const retained = audio as HTMLAudioElement & {
          refresh?: () => Promise<void>;
        };
        void retained.refresh?.().catch(() => {
          // A later native event or explicit Play can restore the session.
        });
      };
      document.addEventListener("visibilitychange", onVisible);
      return () => document.removeEventListener("visibilitychange", onVisible);
    }, [audio, keepAlive, requestedSrc]);
    useEffect(() => {
      // A retained native player may already be playing when the learner
      // navigates back to its transcript. Adopt it only when it still owns this
      // recording: refreshing a previous episode before the source-change
      // effect runs would leak its position and playing state into the new one.
      const nativeAudio = audio as HTMLAudioElement & {
        refresh?: () => Promise<void>;
      };
      if (!requestedSrc || audio.src !== requestedSrc || audio.error) return;
      // Metadata may have arrived before this keyed view mounted. Tell it to
      // adopt the clock without replaying an autoplay/restore seek from zero.
      if (audio.readyState > 0) callbacks.current.onNativeAdopt?.(audio);
      if (keepAlive && audio.readyState > 0 && audio.ended) {
        callbacks.current.onEnded?.({
          currentTarget: audio,
          target: audio,
        } as never);
        return;
      }
      // Pull once as well as listening for events. Android keeps playback alive
      // outside the WebView, so the `play` event can have happened before this
      // screen remounted. `refresh` emits the regular media events afterwards.
      void nativeAudio.refresh?.().catch(() => {});
      if (!audio.paused) {
        callbacks.current.onPlay?.({
          currentTarget: audio,
          target: audio,
        } as never);
        callbacks.current.onTimeUpdate?.({
          currentTarget: audio,
          target: audio,
        } as never);
      }
    }, [audio, keepAlive, requestedSrc]);
    useEffect(() => {
      // A retained native player already owns this recording after the learner
      // leaves the transcript. Retry may resolve the same cached file URI;
      // a failed engine must be reloaded even when that URI is unchanged.
      if (requestedSrc && (audio.src !== requestedSrc || audio.error)) {
        audio.src = requestedSrc;
        audio.load();
      }
    }, [audio, requestedSrc]);
    if (!props.controls) return null;
    return (
      <div className={props.className}>
        <button
          type="button"
          className="primary-btn"
          aria-label={state.playing ? "Pause audio" : "Play audio"}
          onClick={() =>
            state.playing
              ? audio.pause()
              : void audio
                  .play()
                  .catch(() => setState((s) => ({ ...s, error: true })))
          }
        >
          {state.playing ? "Pause" : "Play"}
        </button>
        <input
          aria-label="Audio position"
          type="range"
          min={0}
          max={Number.isFinite(state.duration) ? state.duration : 0}
          step={0.1}
          value={state.position}
          onChange={(e) => {
            audio.currentTime = Number(e.target.value);
          }}
        />
        <span>
          {Math.floor(state.position)} / {Math.floor(state.duration || 0)}s
        </span>
        {state.error && <p role="alert">Audio could not play.</p>}
      </div>
    );
  },
);
export const PlaybackElement = forwardRef<HTMLAudioElement, PlaybackProps>(
  function PlaybackElement(props, ref) {
    const {
      keepAlive,
      resumeOwner,
      resumeEpisodeId,
      onTrackChange,
      onNativeAdopt,
      ...audioProps
    } = props;
    return factory ? (
      <NativeElement
        {...audioProps}
        keepAlive={keepAlive}
        resumeOwner={resumeOwner}
        resumeEpisodeId={resumeEpisodeId}
        onTrackChange={onTrackChange}
        onNativeAdopt={onNativeAdopt}
        ref={ref}
      />
    ) : (
      <audio {...audioProps} ref={ref} />
    );
  },
);
