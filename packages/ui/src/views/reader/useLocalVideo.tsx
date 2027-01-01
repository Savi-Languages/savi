import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasAudioTiming, type ReadingDocument } from "../../lib/reading";
import "../../reading/local-video.css";

// Do not give a playlist or a renamed web document to a native media loader.
// The browser is still responsible for codec support and actual decoding.
function container(bytes: Uint8Array) {
  if (bytes.length < 12) return;
  if (
    bytes[0] === 26 &&
    bytes[1] === 69 &&
    bytes[2] === 223 &&
    bytes[3] === 163
  )
    return "video/webm";
  if (
    String.fromCharCode(...bytes.slice(4, 8)) === "ftyp" &&
    bytes[0] === 0 &&
    bytes[1] === 0 &&
    bytes[2] * 256 + bytes[3] >= 12
  )
    return "video/mp4";
}

type Clip = { url: string; startMs: number };
const unsupported =
  "Choose a playable MP4 or WebM video. Your transcript is still available.";

export function useLocalVideo(
  doc: ReadingDocument,
  scope: string,
  enabled: boolean,
  notice: (message: string) => void,
) {
  const timed = useMemo(
    () =>
      !doc.source &&
      !doc.origin &&
      doc.sentences.length > 0 &&
      doc.sentences.every(hasAudioTiming),
    [doc],
  );
  const allowed = timed && enabled;
  const element = useRef<HTMLVideoElement>(null);
  const pending = useRef<FileReader | null>(null);
  const source = useRef("");
  const [selected, select] = useState<Clip>();
  const clip = allowed ? selected : undefined;

  function dispose() {
    pending.current?.abort();
    pending.current = null;
    const player = element.current;
    if (player) {
      player.pause();
      player.removeAttribute("src");
      player.load();
    }
    if (source.current) URL.revokeObjectURL(source.current);
    source.current = "";
  }
  function close(message = "") {
    dispose();
    select(undefined);
    notice(message);
  }
  useLayoutEffect(() => {
    select(undefined);
    if (!allowed) return;
    const leave = () => {
      if (source.current || pending.current) close();
    };
    const hide = () => {
      if (document.hidden) element.current?.pause();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hide);
      dispose();
    };
  }, [allowed, doc, scope]);

  function choose(file: File | undefined, index: number) {
    if (!file || !allowed) return;
    pending.current?.abort();
    const reader = new FileReader();
    pending.current = reader;
    reader.onerror = () => {
      if (pending.current === reader) close(unsupported);
    };
    reader.onload = () => {
      if (pending.current !== reader) return;
      pending.current = null;
      const type = container(new Uint8Array(reader.result as ArrayBuffer));
      if (!type) return close(unsupported);
      try {
        const url = URL.createObjectURL(file.slice(0, file.size, type));
        source.current = url;
        select({ url, startMs: doc.sentences[index]?.startMs ?? 0 });
        notice("");
      } catch {
        close(unsupported);
      }
    };
    reader.readAsArrayBuffer(file.slice(0, 12));
  }

  return {
    element,
    clip,
    choose: allowed ? choose : undefined,
    close,
    view: clip && (
      <div className="reading-local-video">
        <video
          key={clip.url}
          ref={element}
          playsInline
          disablePictureInPicture
          aria-label="Local video"
          src={clip.url}
          preload="metadata"
          onLoadedMetadata={({ currentTarget: video }) => {
            if (source.current !== clip.url) return;
            if (!video.videoWidth || !Number.isFinite(video.duration))
              return close(unsupported);
            const end = video.duration * 1000;
            // Allow one frame of rounding at the end of the final cue.
            if (
              doc.sentences.some(
                (s) => s.startMs! >= end || s.endMs! > end + 42,
              )
            )
              close("A cue is outside the video. Choose the matching file.");
          }}
          onError={() => {
            if (source.current === clip.url) close(unsupported);
          }}
        />
        <button type="button" onClick={() => close()}>
          Close video
        </button>
      </div>
    ),
  };
}
