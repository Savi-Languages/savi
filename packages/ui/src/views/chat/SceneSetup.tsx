// Before a scene: pick what it's about, or don't.
//
// "Don't" is the default and the recommended path — the whole point is that
// the scene is built from what you owe review on, and choosing a topic
// yourself narrows the vocabulary the planner can reach for. But autonomy is
// one of the three SDT levers the roadmap is explicit about, so the box is
// there for the day you want a pharmacy.

import { useState } from "react";
import PageHeader from "../PageHeader";

interface Props {
  poolSize: number | null;
  busy: boolean;
  error: string | null;
  onStart(request: string | null): void;
  onBack(): void;
}

export default function SceneSetup({ poolSize, busy, error, onStart, onBack }: Props) {
  const [request, setRequest] = useState("");

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-4 md:p-6">
      <PageHeader
        title="Situation practice"
        subtitle="A scene built from the words you owe review on"
        onBack={onBack}
      />

      <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
        <p className="text-sm text-muted">
          You'll be dropped into an everyday situation with someone who wants something from you.
          Speak or type — only in the language you're learning. They'll react like a real person
          would, which includes not understanding you.
        </p>
        {poolSize !== null && (
          <p className="text-sm text-muted">
            {poolSize > 0
              ? `Drawing from ${poolSize} words that are due.`
              : "Nothing is due right now — the scene will use whatever it can."}
          </p>
        )}
      </section>

      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onStart(request.trim() === "" ? null : request.trim());
        }}
      >
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="text-muted">Anywhere in particular? (optional)</span>
          <input
            value={request}
            onChange={(e) => setRequest(e.target.value)}
            placeholder="a pharmacy, a police stop, ordering at a café…"
            className="min-h-11 rounded-md border border-border bg-surface px-3 text-[15px] text-text placeholder:text-muted"
          />
        </label>

        {error !== null && <p className="text-sm text-danger">{error}</p>}

        <button
          type="submit"
          disabled={busy}
          className="min-h-11 self-start rounded-[10px] bg-accent px-4 text-[15px] font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Setting the scene…" : "Begin"}
        </button>
      </form>
    </div>
  );
}
