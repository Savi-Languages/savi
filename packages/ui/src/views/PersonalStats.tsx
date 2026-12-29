import { useEffect, useState } from "react";
import { Glyph } from "../coast/studio/Glyph";
import { guardAccount, optionalAccountSubject } from "../lib/accountSubject";
import { api } from "../lib/instances";

type Stats = {
  lang: string;
  fromMs: number;
  toMs: number;
  measuredMs: number;
  known: number | null;
  saved: number;
  due: number;
};

export default function PersonalStats({
  lang,
  from,
  to,
}: {
  lang: string;
  from: number;
  to: number;
}) {
  const [open, toggle] = useState(false);
  const [refresh, retry] = useState(0);
  const [report, show] = useState<{ key: string; data?: Stats }>();
  const code = lang.toLowerCase().split(/[-_]/)[0];
  const user = optionalAccountSubject(api.token);
  const key = JSON.stringify([user, api.baseUrl, code, from, to, refresh]);
  useEffect(() => {
    if (!open || !user) return;
    const controller = new AbortController();
    const guard = guardAccount(api);
    const query = new URLSearchParams({
      lang: code,
      fromMs: String(from),
      toMs: String(to),
    });
    void api
      .getJson<Stats>("/v2/stats/personal?" + query, controller.signal)
      .then((data) => {
        guard();
        if (controller.signal.aborted) return;
        if (
          data.lang !== code ||
          data.fromMs !== from ||
          data.toMs !== to ||
          ![
            data.measuredMs,
            data.due,
            data.saved,
            ...(data.known === null ? [] : [data.known]),
          ].every((n) => Number.isSafeInteger(n) && n >= 0)
        )
          throw Error();
        show({ key, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) show({ key });
      });
    return () => controller.abort();
  }, [open, user, key, from, to, code]);
  if (!user) return null;
  const data = report?.key === key ? report.data : undefined;
  return (
    <section className="personalStats">
      <button
        className="link"
        type="button"
        aria-expanded={open}
        onClick={() => {
          show(undefined);
          toggle(!open);
        }}
      >
        Personal stats · {code.toUpperCase()}
        <Glyph name="Expand" />
      </button>
      {open && (
        <>
          {data ? (
            <>
              <p>Measured today · {Math.round(data.measuredMs / 60000)} min</p>
              <p>Known words · {data.known ?? "Unavailable"}</p>
              <p>Saved · {data.saved}</p>
              <p>Episode cards due · {data.due}</p>
              <p>
                <small>
                  Synced activity. Excludes imported time and local clip
                  history.
                </small>
              </p>
            </>
          ) : (
            <p role="status">
              {report?.key === key ? "Stats unavailable" : "Loading stats…"}
            </p>
          )}
          <button
            type="button"
            className="link"
            onClick={() => retry((n) => n + 1)}
          >
            Refresh stats
          </button>
        </>
      )}
    </section>
  );
}
