import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { articleSource, readArticle } from "../lib/articleReader";
import type { ImmersionInbox } from "../lib/immersionInbox";
import ReadingDialog from "./ReadingDialog";

export default function InboxArticle({
  store,
  saving,
  error,
  onClose,
  onSave,
}: {
  store: ImmersionInbox;
  saving: boolean;
  error: string;
  onClose(): void;
  onSave(text: string, source: string): void;
}) {
  const [input, change] = useState("");
  const [text, display] = useState("");
  const [selection, select] = useState("");
  const [loading, wait] = useState(false);
  const [failed, fail] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const source = articleSource(input);

  function highlight(area: HTMLTextAreaElement) {
    select(area.value.slice(area.selectionStart, area.selectionEnd));
  }
  function extend(event: KeyboardEvent<HTMLTextAreaElement>) {
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
    const area = event.currentTarget;
    if (
      !shiftKey ||
      ctrlKey ||
      metaKey ||
      altKey ||
      (key !== "ArrowLeft" && key !== "ArrowRight") ||
      typeof Intl.Segmenter !== "function"
    )
      return;
    // Read-only fields do not consistently extend their range with Shift.
    // Keep the original anchor and move the other end by one grapheme.
    const { selectionStart, selectionEnd, selectionDirection } = area;
    const backward = selectionDirection === "backward";
    const anchor = backward ? selectionEnd : selectionStart;
    const cursor = backward ? selectionStart : selectionEnd;
    const right = key === "ArrowRight";
    const segments = new Intl.Segmenter(undefined, {
      granularity: "grapheme",
    }).segment(area.value);
    const next = segments.containing(right ? cursor : cursor - 1);
    event.preventDefault();
    if (!next) return;
    const edge = next.index + (right ? next.segment.length : 0);
    area.setSelectionRange(
      Math.min(edge, anchor),
      Math.max(edge, anchor),
      edge < anchor ? "backward" : "forward",
    );
    highlight(area);
  }

  useLayoutEffect(() => () => pending.current?.abort(), [store]);
  function close() {
    pending.current?.abort();
    onClose();
  }
  async function preview() {
    if (!source || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    wait(true);
    fail(false);
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      store.guard();
      const intro = await readArticle(source.url, controller.signal);
      store.guard();
      if (!controller.signal.aborted) display(intro);
    } catch {
      fail(true);
    } finally {
      clearTimeout(timeout);
      pending.current = null;
      wait(false);
    }
  }

  return (
    <ReadingDialog page title="Read a public article" onClose={close}>
      <section className="coast-inbox coast-article">
        {text && source ? (
          <>
            <h3>{source.title}</h3>
            <small>{source.url}</small>
            <label>
              Select a passage from the introduction
              <textarea
                readOnly
                spellCheck={false}
                value={text}
                onKeyDown={extend}
                onKeyUp={(event) => highlight(event.currentTarget)}
                onSelect={(event) => highlight(event.currentTarget)}
                onPointerUp={(event) => highlight(event.currentTarget)}
              />
            </label>
            <small>
              Only the selected text and its source will be saved in this inbox.
              Saving ends access.
            </small>
            <button
              className="coast-sheet-done"
              disabled={saving || !selection.trim()}
              onClick={() => onSave(selection, source.url)}
            >
              Save selection
            </button>
          </>
        ) : (
          <>
            <p>
              Paste an English or Japanese Wikipedia article link. Read other
              sites in your browser and paste a passage in the inbox.
            </p>
            <label>
              Public article URL
              <input
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={821}
                readOnly={loading}
                value={input}
                placeholder="https://ja.wikipedia.org/wiki/…"
                onChange={(e) => {
                  change(e.target.value);
                  fail(false);
                }}
              />
            </label>
            {input && !source && (
              <p role="alert">
                Use a public HTTPS /wiki/ link without page options, fragments
                or private paths.
              </p>
            )}
            <small>
              {source ? source.host : "Wikipedia"} will receive one request for
              this title without cookies. Savi reads plain text only and keeps
              no browsing history.
            </small>
            <button
              className="coast-sheet-done"
              disabled={loading || !source}
              onClick={() => void preview()}
            >
              {loading ? "Reading…" : "Allow once and read"}
            </button>
            {failed && source && (
              <p role="alert">
                No introduction available.{" "}
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={close}
                >
                  Open in browser
                </a>
              </p>
            )}
          </>
        )}
        <button onClick={close} disabled={saving}>
          {loading || text ? "Turn off and close" : "Back to inbox"}
        </button>
        {error && <p role="alert">{error}</p>}
      </section>
    </ReadingDialog>
  );
}
