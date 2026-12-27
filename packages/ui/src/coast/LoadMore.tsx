import { useEffect, useRef } from "react";
import LoadingLabel from "../views/LoadingLabel";
// One observation per page. Keep the button usable by keyboard and older
// WebViews.
export default function LoadMore({
  count,
  load,
  busy = false,
  failed = false,
}: {
  count: number;
  load: () => void;
  busy?: boolean;
  failed?: boolean;
}) {
  const node = useRef<HTMLButtonElement>(null),
    latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    if (
      !node.current ||
      busy ||
      failed ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    let alive = true;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!alive || !entry?.isIntersecting) return;
        alive = false;
        observer.disconnect();
        latest.current();
      },
      { rootMargin: "0px 0px 160px" },
    );
    observer.observe(node.current);
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [count, busy, failed]);
  return (
    <button
      type="button"
      className="coast-load-more"
      ref={node}
      disabled={busy}
      onClick={load}
    >
      {busy ? (
        <LoadingLabel>Loading more…</LoadingLabel>
      ) : failed ? (
        "Retry"
      ) : (
        "Load more"
      )}
    </button>
  );
}
