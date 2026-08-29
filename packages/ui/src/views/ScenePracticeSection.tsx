// Settings → Scene practice (SV-10).
//
// The GLOBAL difficulty dials, which is a different thing from the on-demand
// ones inside a scene (tapping a word, revealing hidden text, asking how to
// say something). Those are per-moment escape hatches and deliberately not
// persisted — needing one now says nothing about wanting it always.
//
// The Advanced group is the machinery behind "measure and steer", tucked into
// a <details> because most people should never need it and the two who do will
// go looking.

import { useState } from "react";
import { describeError } from "../lib/api";
import { api } from "../lib/instances";
import { useChatSettings } from "../lib/chat/settings";
import type { ChatSettings } from "../lib/chat/settings";

export default function ScenePracticeSection() {
  const { settings, loaded, update } = useChatSettings(api);
  const [error, setError] = useState<string | null>(null);

  const set = (patch: Partial<ChatSettings>) => {
    update({ ...settings, ...patch }).catch((e) => setError(describeError(e)));
  };
  const setThreshold = (patch: Partial<ChatSettings["thresholds"]>) => {
    set({ thresholds: { ...settings.thresholds, ...patch } });
  };

  return (
    <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div>
        <h2 className="text-[15px] font-medium text-text">Scene practice</h2>
        <p className="text-sm text-muted">
          How hard scenes are by default. You can always tap a word, reveal what was said, or ask
          how to phrase something mid-scene — those are per-moment and aren't settings.
        </p>
      </div>

      {error !== null && <p className="text-sm text-danger">{error}</p>}

      <Toggle
        label="Show what characters say"
        hint="Off is listening practice — you can still reveal any line."
        checked={settings.npcTextWithAudio}
        disabled={!loaded}
        onChange={(v) => set({ npcTextWithAudio: v })}
      />
      <Toggle
        label="Read lines aloud"
        checked={settings.voiceOut}
        disabled={!loaded}
        onChange={(v) => set({ voiceOut: v })}
      />
      <Toggle
        label="Narrate in the language you're learning"
        hint="Stage directions and descriptions. Speech is always in the target language."
        checked={settings.narrationInTarget}
        disabled={!loaded}
        onChange={(v) => set({ narrationInTarget: v })}
      />
      <Toggle
        label="Speak your turns by default"
        hint="Only for what you say — actions are always typed."
        checked={settings.speakByDefault}
        disabled={!loaded}
        onChange={(v) => set({ speakByDefault: v })}
      />

      <details className="mt-1 text-sm">
        <summary className="cursor-pointer text-muted transition-colors hover:text-text">
          Advanced
        </summary>
        <div className="mt-3 flex flex-col gap-3 border-l-2 border-border pl-3">
          <p className="text-xs text-muted">
            Savi checks every line a character says against what it thinks you know, and asks for a
            simpler one when it is too far ahead of you.
          </p>
          <Slider
            label="Count a word as unknown below"
            value={settings.thresholds.recall}
            disabled={!loaded}
            onChange={(v) => setThreshold({ recall: v })}
            format={(v) => `${Math.round(v * 100)}% recall`}
          />
          <Slider
            label="Ask for a simpler line above"
            value={settings.thresholds.unknownRatio}
            disabled={!loaded}
            onChange={(v) => setThreshold({ unknownRatio: v })}
            format={(v) => `${Math.round(v * 100)}% unknown words`}
          />
          <Toggle
            label="Label unknown words without asking"
            hint="Otherwise you tap a word to see it."
            checked={settings.thresholds.autoGloss}
            disabled={!loaded}
            onChange={(v) => setThreshold({ autoGloss: v })}
          />
        </div>
      </details>
    </section>
  );
}

function Toggle({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(v: boolean): void;
}) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 size-4 accent-[var(--color-accent)]"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-text">{label}</span>
        {hint !== undefined && <span className="block text-xs text-muted">{hint}</span>}
      </span>
    </label>
  );
}

function Slider({
  label,
  value,
  disabled,
  onChange,
  format,
}: {
  label: string;
  value: number;
  disabled?: boolean;
  onChange(v: number): void;
  format(v: number): string;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-text">{label}</span>
        <span className="tabular-nums text-xs text-muted">{format(value)}</span>
      </span>
      <input
        type="range"
        // Never 0 or 1: one flags nothing and the other flags everything, with
        // no visible reason either way. The parser rejects them too.
        min={0.05}
        max={0.95}
        step={0.05}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="accent-[var(--color-accent)]"
      />
    </label>
  );
}
