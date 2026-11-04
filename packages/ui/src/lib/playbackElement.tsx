import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type AudioHTMLAttributes,
} from "react";
export type AudioOptions = { startMs?: number; endMs?: number };
type Factory = (src: string, options?: AudioOptions) => HTMLAudioElement;
let factory: Factory | null = null;
/**
 * Mobile supplies a native media-session-backed element. Other hosts retain
 * HTML audio.
 */
export function configurePlaybackElement(next: Factory | null): void {
  factory = next;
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
const NativeElement = forwardRef<
  HTMLAudioElement,
  AudioHTMLAttributes<HTMLAudioElement>
>(function NativeElement(props, ref) {
  const [audio] = useState(() => factory!("", {}));
  const callbacks = useRef(props);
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
    } as const;
    const clean = Object.entries(mapping).map(([event, key]) => {
      const listener = () => {
        const fn = callbacks.current[key];
        fn?.({ currentTarget: audio, target: audio } as never);
      };
      audio.addEventListener(event, listener);
      return () => audio.removeEventListener(event, listener);
    });
    return () => {
      clean.forEach((c) => c());
      disposePlaybackAudio(audio);
    };
  }, [audio]);
  useEffect(() => {
    if (props.src) {
      audio.src = String(props.src);
      audio.load();
    }
  }, [audio, props.src]);
  return null;
});
export const PlaybackElement = forwardRef<
  HTMLAudioElement,
  AudioHTMLAttributes<HTMLAudioElement>
>(function PlaybackElement(props, ref) {
  return factory ? (
    <NativeElement {...props} ref={ref} />
  ) : (
    <audio {...props} ref={ref} />
  );
});
