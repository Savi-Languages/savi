// One model dropdown, used wherever a provider's model is chosen — the
// everyday choice, the learning chain's, and the scene's. The same list, the
// same "Other" escape into a typed id, so the three cannot drift apart.

import { useState } from "react";
import type { AiProviderSpec } from "../lib/aiProviders";
import { modelChoices } from "../lib/aiProviders";

/** Sentinel for the dropdown's "Other" row. Not a model id, and it cannot
 *  collide with one: no provider uses a space. */
const CUSTOM = "custom model";

export default function ModelPicker({
  spec,
  value,
  lead = "default",
  onChoose,
}: {
  spec: AiProviderSpec;
  /** The stored choice, or undefined for the default. */
  value: string | undefined;
  /** Which default leads the list and is marked "(default)". */
  lead?: "default" | "learning";
  onChoose(model: string): void;
}) {
  const [typing, setTyping] = useState(false);
  const fallback =
    lead === "learning"
      ? (spec.learningModel ?? spec.defaultModel)
      : spec.defaultModel;
  if (typing) {
    return (
      <ModelInput
        onDone={(m) => {
          if (m !== "") onChoose(m);
          setTyping(false);
        }}
      />
    );
  }
  return (
    <select
      value={value ?? fallback}
      onChange={(e) =>
        e.target.value === CUSTOM ? setTyping(true) : onChoose(e.target.value)
      }
      className={
        "min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1.5 " +
        "text-sm text-text"
      }
    >
      {modelChoices(spec, value, lead).map((m) => (
        <option key={m} value={m}>
          {m}
          {m === fallback ? " (default)" : ""}
        </option>
      ))}
      {/* The catalogue is hand-kept and always behind. A model released this
          week is reachable the day it ships. */}
      <option value={CUSTOM}>Other</option>
    </select>
  );
}

/** A one-shot field for a model id the catalogue does not know.
 *
 *  Commits on Enter or blur and cancels on Escape, so it behaves like the
 *  select it replaced — one interaction, no save button. */
function ModelInput({ onDone }: { onDone(model: string): void }) {
  const [value, setValue] = useState("");
  return (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => onDone(value.trim())}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onDone(value.trim());
        }
        if (e.key === "Escape") onDone("");
      }}
      placeholder="model id"
      className={
        "min-w-0 flex-1 rounded-md border border-accent bg-bg px-2 py-1.5 " +
        "text-sm text-text"
      }
    />
  );
}
