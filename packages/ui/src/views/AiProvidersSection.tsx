// The user's own LLM provider keys (SV-10) — bring-your-own-key.
//
// Sibling of ApiKeysSection, deliberately separate rather than a provider
// dropdown bolted onto it: the two classes behave differently in the one way
// that matters to the person reading the screen. An OpenSubtitles key is shown
// back to you; these are not, because the CLOUD spends them and no client ever
// needs the value. Everything worth testing lives in ../lib/aiProviders.

import { useEffect, useState } from "react";
import {
  AI_PROVIDERS,
  findProvider,
  inPrecedenceOrder,
  isAiProvider,
  modelChoices,
  providerName,
  reachableProviders,
} from "../lib/aiProviders";
import { useModelChoices } from "../lib/aiSettings";
import { describeError } from "../lib/api";
import { api } from "../lib/instances";
import type { UserApiKey } from "../lib/types";

export default function AiProvidersSection() {
  const [keys, setKeys] = useState<UserApiKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState(AI_PROVIDERS[0].id);
  const [newKey, setNewKey] = useState("");
  const [adding, setAdding] = useState(false);
  const { choices, choose, learning, chooseLearning } = useModelChoices(api);
  const [typingLearning, setTypingLearning] = useState<string | null>(null);
  /** Which provider's model is being typed rather than picked. */
  const [typing, setTyping] = useState<string | null>(null);

  // One list call, filtered here: the endpoint takes a single provider, and
  // seven round trips to render one section would be silly.
  const load = () => {
    api
      .listApiKeys()
      .then((res) => setKeys(inPrecedenceOrder(res.keys.filter((k) => isAiProvider(k.provider)))))
      .catch((e) => setError(describeError(e)));
  };
  useEffect(load, []);

  const spec = findProvider(provider);
  const add = () => {
    const key = newKey.trim();
    if (key === "" || adding) return;
    setAdding(true);
    setError(null);
    api
      .addApiKey({
        provider,
        key,
      })
      .then(() => {
        setNewKey("");
        load();
      })
      .catch((e) => setError(describeError(e)))
      .finally(() => setAdding(false));
  };

  return (
    <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4">
      <div>
        <h2 className="text-[15px] font-medium text-text">Your own AI provider keys</h2>
        <p className="text-sm text-muted">
          Optional. Savi spends yours before its own, newest key first.
        </p>
      </div>

      {error !== null && <p className="text-sm text-danger">{error}</p>}

      {keys !== null && keys.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {keys.map((key, i) => (
            <li key={key.id} className="flex flex-wrap items-center gap-2 text-sm">
              {/* Listed in the order they are spent, so the badge names a fact
                  about the chain rather than about this list's sorting. */}
              <span className="w-14 shrink-0 text-xs text-muted">{i === 0 ? "first" : `${i + 1}.`}</span>
              <span className="font-medium text-text">{providerName(key.provider)}</span>
              <code className="rounded bg-surface-2 px-1.5 py-0.5 text-muted">{key.key}</code>

              <DeleteKeyButton id={key.id} onDeleted={load} />
            </li>
          ))}
        </ul>
      )}
      {keys !== null && keys.length === 0 && (
        <p className="text-sm text-muted">No keys yet — Savi is using its own.</p>
      )}

      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
          className="rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text"
        >
          {AI_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder="API key"
          // type=password so a key isn't left on screen; it is write-only
          // anyway, so there is nothing to reveal later.
          type="password"
          autoComplete="off"
          className="min-w-0 flex-1 rounded-md border border-border bg-bg px-3 py-1.5 text-sm text-text"
        />

        <button
          type="submit"
          disabled={adding || newKey.trim() === ""}
          className="rounded-[10px] border border-border px-3 py-1.5 text-sm text-text transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
        >
          {adding ? "Adding…" : "Add"}
        </button>
      </form>

      {spec && <p className="text-xs text-muted">Get a key at {spec.keysUrl}</p>}
      {keys !== null && reachableProviders(keys).length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <p className="text-sm text-text">Model</p>
          {reachableProviders(keys).map((p) => (
            <div key={p.id} className="flex items-center gap-2 text-sm">
              <span className="w-28 shrink-0 text-muted">{p.name}</span>
              {typing === p.id ? (
                <ModelInput
                  onDone={(m) => {
                    if (m !== "") choose(p.id, m);
                    setTyping(null);
                  }}
                />
              ) : (
                <select
                  value={choices[p.id] ?? p.defaultModel}
                  onChange={(e) =>
                    e.target.value === CUSTOM ? setTyping(p.id) : choose(p.id, e.target.value)
                  }
                  className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text"
                >
                  {modelChoices(p, choices[p.id]).map((m) => (
                    <option key={m} value={m}>
                      {m}
                      {m === p.defaultModel ? " (default)" : ""}
                    </option>
                  ))}
                  {/* The catalogue is hand-kept and always behind. A model
                      released this week is reachable the day it ships. */}
                  <option value={CUSTOM}>Other</option>
                </select>
              )}
            </div>
          ))}
          <p className="text-xs text-muted">Model ids change — if one stops working, the error names it.</p>
          {/* The one non-obvious cost fact. Prompt caching is per-model, and
              the minimum prefix on Haiku 4.5 (4096 tokens) is above what a
              scene call sends (~1300), so on Haiku the cache never fires.
              With cache reads at a tenth of the price, a cached Sonnet 5 beat
              costs about what an uncached Haiku one does. */}
          {reachableProviders(keys).some((p) => p.id === "anthropic") && (
            <p className="text-xs text-muted">
              Scene prompts are cached on Sonnet 5 and Opus 5, not on Haiku 4.5 (its cache needs a
              longer prompt than a scene sends) — a cached Sonnet 5 beat costs about the same as
              an uncached Haiku one.
            </p>
          )}
        </div>
      )}

      {/* The strong chain — learning cards, watch review, episode discovery —
          runs a stronger model than a scene beat needs. It is a separate
          choice, because a learner may well want Haiku for every beat and
          Opus for the cards the scene produces. Only providers in that chain
          are listed; a key for another is spent on the everyday paths alone. */}
      {keys !== null && reachableProviders(keys).some((p) => p.learningModel) && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <p className="text-sm text-text">Learning model</p>
          <p className="text-xs text-muted">
            For learning cards, watch review and discovery — the calls where quality matters most.
          </p>
          {reachableProviders(keys)
            .filter((p) => p.learningModel)
            .map((p) => (
              <div key={p.id} className="flex items-center gap-2 text-sm">
                <span className="w-28 shrink-0 text-muted">{p.name}</span>
                {typingLearning === p.id ? (
                  <ModelInput
                    onDone={(m) => {
                      if (m !== "") chooseLearning(p.id, m);
                      setTypingLearning(null);
                    }}
                  />
                ) : (
                  <select
                    value={learning[p.id] ?? p.learningModel}
                    onChange={(e) =>
                      e.target.value === CUSTOM
                        ? setTypingLearning(p.id)
                        : chooseLearning(p.id, e.target.value)
                    }
                    className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text"
                  >
                    {modelChoices(p, learning[p.id], "learning").map((m) => (
                      <option key={m} value={m}>
                        {m}
                        {m === p.learningModel ? " (default)" : ""}
                      </option>
                    ))}
                    <option value={CUSTOM}>Other</option>
                  </select>
                )}
              </div>
            ))}
        </div>
      )}

      <p className="text-xs text-muted">
        Keys are encrypted and never shown again. To change one, add the new and remove the old.
      </p>
    </section>
  );
}

function DeleteKeyButton({ id, onDeleted }: { id: string; onDeleted(): void }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);

  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        if (!armed) {
          setArmed(true);
          return;
        }
        setBusy(true);
        api
          .deleteApiKey(id)
          .then(onDeleted)
          .catch(() => setBusy(false));
      }}
      className={
        "ml-auto rounded-md border px-2 py-0.5 text-xs transition-colors " +
        (armed
          ? "border-danger bg-danger/10 text-danger"
          : "border-border text-muted hover:border-danger hover:text-danger")
      }
    >
      {busy ? "…" : armed ? "really?" : "remove"}
    </button>
  );
}

/** Sentinel for the dropdown's "Other" row. Not a model id, and it
 *  cannot collide with one: no provider uses a space. */
const CUSTOM = "custom model";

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
      className="min-w-0 flex-1 rounded-md border border-accent bg-bg px-2 py-1.5 text-sm text-text"
    />
  );
}
