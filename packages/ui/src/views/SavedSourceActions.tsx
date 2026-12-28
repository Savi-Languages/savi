import { useState, useRef, useEffect } from "react";
import { savedDestination } from "../lib/savedSources";
import type { WatchReviewItem } from "../lib/watchReview";
import type { navigate } from "../lib/navigation";
import Icon from "./Icon";

export default function SavedSourceActions({
  item,
  openRoute,
  close,
  remove,
}: {
  item: WatchReviewItem;
  openRoute: typeof navigate;
  close(): void;
  remove?: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, report] = useState("");
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  async function run(mode: "read" | "listen" | "remove") {
    setBusy(true);
    report("");
    try {
      if (mode === "remove") {
        await remove?.();
        if (live.current) close();
      } else {
        const route = await savedDestination(item, mode === "listen");
        if (live.current) {
          close();
          openRoute(route);
        }
      }
    } catch {
      if (live.current) {
        report(
          mode === "remove"
            ? "Couldn’t remove this save. Reconnect and try again."
            : "Source unavailable. Reconnect or restore the original and try again.",
        );
        setBusy(false);
      }
    }
  }
  return (
    <>
      <div>
        <button disabled={busy} onClick={() => void run("read")}>
          Read <Icon name="book" size={16} />
        </button>
        {item.textTiming !== "untimed" && item.lineEndMs > item.lineStartMs && (
          <button disabled={busy} onClick={() => void run("listen")}>
            Listen <Icon name="headphones" size={16} />
          </button>
        )}
        {remove && (
          <button disabled={busy} onClick={() => void run("remove")}>
            Remove from Saved
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
