import ReadingDialog from "@ui/views/ReadingDialog";
import MediaIdentityPicker from "@ui/views/MediaIdentityPicker";
import type { NetflixPreviewRow } from "@savi/ui";
import { NetflixImportPreview } from "@savi/ui";
import { useState } from "react";
import type { ReviewQaFixture } from "./reviewFixture";
export function ImportPreviewSample({
  identity,
  surface,
}: Pick<ReviewQaFixture, "identity"> & { surface: string | null }) {
  const preview = surface === "history";
  const [matching, match] = useState<number>();
  const [visible, show] = useState(true);
  const [rows, setRows] = useState<NetflixPreviewRow[]>(
    [1, 2].map((n) => ({
      row: {
        title: preview
          ? "海辺の手紙 S01E0" + n
          : `Antihero: Season 1: Episode ${n}`,
        date: "2026-09-01",
        ordinal: 0,
        line: n + 1,
      },
      identity: preview
        ? null
        : { ...identity, episode: n, runtimeMinutes: null },
      status: preview ? "needs-match" : "needs-runtime",
    })),
  );
  const update = (index: number, source: NetflixPreviewRow["identity"]) => {
    match(undefined);
    setRows((old) =>
      old.map((r, i) =>
        i === index ? { ...r, identity: source, status: "ready" } : r,
      ),
    );
  };
  const body = (
    <NetflixImportPreview
      rows={rows}
      busy={false}
      onMatch={match}
      onSuggest={
        preview
          ? async (group) => ({
              candidates: 1,
              unresolved: 0,
              suggestions: group.entries.map(({ index }) => ({
                index,
                identity: {
                  ...identity,
                  title: "海辺の手紙",
                  episode: index + 1,
                  runtimeMinutes: 24,
                },
                episodeTitle: "夕暮れの灯台",
                reason: "Season and episode match the viewing record.",
              })),
            })
          : undefined
      }
      onApplySuggestions={async (list) => {
        for (const item of list) update(item.index, item.identity);
      }}
      onRuntime={(index, minutes) =>
        setRows((old) =>
          old.map((r, i) =>
            i === index
              ? {
                  ...r,
                  status: "ready",
                  identity: { ...r.identity!, runtimeMinutes: minutes },
                }
              : r,
          ),
        )
      }
      onRuntimeBatch={(indices, minutes) =>
        setRows((old) =>
          old.map((r, i) =>
            indices.includes(i)
              ? {
                  ...r,
                  status: "ready",
                  identity: { ...r.identity!, runtimeMinutes: minutes },
                }
              : r,
          ),
        )
      }
      onSkip={(index, skip) =>
        setRows((old) => old.map((r, i) => (i === index ? { ...r, skip } : r)))
      }
      onOverrideCapture={() => {}}
    />
  );
  if (!preview) return body;
  return (
    <ReadingDialog
      title="Check viewing history"
      page
      active={visible}
      onClose={() => show(false)}
    >
      {body}
      {matching !== undefined && (
        <MediaIdentityPicker
          initialTitle={rows[matching].row.title}
          onCancel={() => match(undefined)}
          onChoose={(item) => update(matching, item)}
        />
      )}
    </ReadingDialog>
  );
}
