import { useLayoutEffect, useState } from "react";
import { youTubeLinks } from "../../lib/youTubePreview";
import ReadingDialog from "../ReadingDialog";
import { formatReaderTime } from "./readerActions";
import "../../reading/youtube-preview.css";

export function YouTubePreview({
  text,
  startMs,
  onStudy,
  onClose,
}: {
  text: string;
  startMs: number;
  onStudy(): void;
  onClose(): void;
}) {
  const [input, change] = useState("");
  const [allowed, allow] = useState(false);
  const links = youTubeLinks(input, startMs);
  useLayoutEffect(() => {
    function hide() {
      if (document.hidden) onClose();
    }
    window.addEventListener("pagehide", onClose);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", onClose);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [onClose]);

  return (
    <ReadingDialog page title="Watch this line" onClose={onClose}>
      <section className="reading-youtube">
        {allowed && links ? (
          <iframe
            title="YouTube video"
            src={links.embed}
            sandbox="allow-scripts allow-same-origin"
            referrerPolicy="strict-origin"
            allowFullScreen
          />
        ) : (
          <>
            <label>
              Public YouTube link
              <input
                type="text"
                inputMode="url"
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="none"
                value={input}
                maxLength={200}
                onChange={(e) => change(e.target.value)}
              />
            </label>
            {input && !links && (
              <p role="alert">
                Use a public youtube.com/watch or youtu.be link without extra
                options. For other sites, use your browser.
              </p>
            )}
            <small>
              YouTube will receive the video ID, the start time and this app’s
              web address. Your transcript stays here. The video may start a few
              seconds before the line.
            </small>
            <button
              className="coast-sheet-done"
              disabled={!links}
              onClick={() => allow(true)}
            >
              Allow this video once
            </button>
          </>
        )}
        <p>
          <strong>{formatReaderTime(startMs)}</strong> · {text}
        </p>
        {allowed && (
          <button className="coast-sheet-done" onClick={onStudy}>
            Close video and study this line
          </button>
        )}
        {links && (
          <>
            <small>
              Blocked, protected or sign-in required? Use your browser with the
              extension. Opening the browser ends this preview.
            </small>
            <a
              href={links.watch}
              rel="noopener noreferrer"
              target="_blank"
              onClick={onClose}
            >
              Open in browser
            </a>
          </>
        )}
        <button onClick={onClose}>
          {allowed ? "Turn off and close" : "Back to transcript"}
        </button>
      </section>
    </ReadingDialog>
  );
}
