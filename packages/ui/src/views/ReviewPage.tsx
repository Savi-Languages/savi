import PageHeader from "./PageHeader";

// Review (SV-22). The reviewer itself is SV-20's, built in parallel; this is
// the page it mounts into.
//
// SV-20 plugs in at exactly two places:
//   1. `reviewQueue` in lib/instances.ts — swap NullReviewQueue for the real one
//   2. the placeholder below — replace with <ReviewerView lang={lang} />
// and inside its own component, `useEngagementClock({ kind: "flashcard", … })`
// (shipped in SV-21) so review time lands in Stats like everything else.
export default function ReviewPage() {
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Review" subtitle="Spaced retrieval practice" />
      <div className="rounded-card border border-dashed border-border bg-surface p-8 text-center">
        <p className="text-[15px] text-muted">
          The reviewer is on its way. Words you meet while watching are already being
          collected — nothing is lost in the meantime.
        </p>
      </div>
    </div>
  );
}
