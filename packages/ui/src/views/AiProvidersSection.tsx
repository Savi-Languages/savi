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
  providerName,
  reachableProviders,
} from "../lib/aiProviders";
import { useModelChoices } from "../lib/aiSettings";
import ModelPicker from "./ModelPicker";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api } from "../lib/instances";
import type { UserApiKey } from "../lib/types";
import FaultNotice from "./FaultNotice";

export default function AiProvidersSection() {
  const [keys, setKeys] = useState<UserApiKey[] | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [provider, setProvider] = useState(AI_PROVIDERS[0].id);
  const [newKey, setNewKey] = useState("");
  const [adding, setAdding] = useState(false);
  const { choices, choose, learning, chooseLearning } = useModelChoices(api);

  // One list call, filtered here: the endpoint takes a single provider, and
  // seven round trips to render one section would be silly.
  const load = () => {
    api
      .listApiKeys()
      .then((res) =>
        setKeys(
          inPrecedenceOrder(res.keys.filter((k) => isAiProvider(k.provider))),
        ),
      )
      .catch((e) =>
        setError(
          toSaviError(e, {
            component: "ui.aiProvidersSection",
            code: "save_failed",
          }),
        ),
      );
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
      .catch((e) =>
        setError(
          toSaviError(e, {
            component: "ui.aiProvidersSection",
            code: "save_failed",
          }),
        ),
      )
      .finally(() => setAdding(false));
  };

  return (
    <section
      className={
        "flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
      }
    >
      <div>
        <h2 className="text-[15px] font-medium text-text">
          Your own AI provider keys
        </h2>
        <p className="text-sm text-muted">
          Optional. Savi spends yours before its own, newest key first.
        </p>
      </div>

      {error !== null && <FaultNotice fault={error} />}

      {keys !== null && keys.length > 0 && (
        <ul className="flex flex-col gap-1.5">
          {keys.map((key, i) => (
            <li
              key={key.id}
              className="flex flex-wrap items-center gap-2 text-sm"
            >
              {/* Listed in the order they are spent, so the badge names a fact
                  about the chain rather than about this list's sorting. */}
              <span className="w-14 shrink-0 text-xs text-muted">
                {i === 0 ? "first" : `${i + 1}.`}
              </span>
              <span className="font-medium text-text">
                {providerName(key.provider)}
              </span>
              <code className="rounded bg-surface-2 px-1.5 py-0.5 text-muted">
                {key.key}
              </code>

              <DeleteKeyButton id={key.id} onDeleted={load} />
            </li>
          ))}
        </ul>
      )}
      {keys !== null && keys.length === 0 && (
        <p className="text-sm text-muted">
          No keys yet — Savi is using its own.
        </p>
      )}

      <form
        className="settings-key-form"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <label>
          Provider
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className={
              "rounded-md border border-border bg-bg px-2 py-1.5 text-sm " +
              "text-text"
            }
          >
            {AI_PROVIDERS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          API key
          <input
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            // type=password so a key isn't left on screen; it is write-only
            // anyway, so there is nothing to reveal later.
            type="password"
            autoComplete="off"
            spellCheck={false}
            className={
              "min-w-0 flex-1 rounded-md border border-border bg-bg px-3 " +
              "py-1.5 text-sm text-text"
            }
          />
        </label>

        <button
          type="submit"
          disabled={adding || newKey.trim() === ""}
          className={
            "rounded-[10px] border border-border px-3 py-1.5 text-sm " +
            "text-text transition-colors hover:border-accent " +
            "hover:text-accent disabled:opacity-50"
          }
        >
          {adding ? "Adding…" : "Add key"}
        </button>
      </form>

      {spec && (
        <p className="text-xs text-muted">Get a key at {spec.keysUrl}</p>
      )}
      {keys !== null && reachableProviders(keys).length > 0 && (
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <p className="text-sm text-text">Model</p>
          {reachableProviders(keys).map((p) => (
            <div key={p.id} className="flex items-center gap-2 text-sm">
              <span className="w-28 shrink-0 text-muted">{p.name}</span>
              <ModelPicker
                spec={p}
                value={choices[p.id]}
                onChoose={(m) => choose(p.id, m)}
              />
            </div>
          ))}
          <p className="text-xs text-muted">
            Model ids change — if one stops working, the error names it.
          </p>
          {/* The one non-obvious cost fact. Prompt caching is per-model, and
              the minimum prefix on Haiku 4.5 (4096 tokens) is above what a
              scene call sends (~1300), so on Haiku the cache never fires.
              With cache reads at a tenth of the price, a cached Sonnet 5 beat
              costs about what an uncached Haiku one does. */}
          {reachableProviders(keys).some((p) => p.id === "anthropic") && (
            <p className="text-xs text-muted">
              Scene prompts are cached on Sonnet 5 and Opus 5, not on Haiku 4.5
              (its cache needs a longer prompt than a scene sends) — a cached
              Sonnet 5 beat costs about the same as an uncached Haiku one.
            </p>
          )}
        </div>
      )}

      {/* The strong chain — learning cards, watch review, episode discovery —
          runs a stronger model than a scene beat needs. It is a separate
          choice, because a learner may well want Haiku for every beat and
          Opus for the cards the scene produces. Only providers in that chain
          are listed; a key for another is spent on the everyday paths
          alone. */}
      {keys !== null &&
        reachableProviders(keys).some((p) => p.learningModel) && (
          <div className="flex flex-col gap-2 border-t border-border pt-3">
            <p className="text-sm text-text">Learning model</p>
            <p className="text-xs text-muted">
              For learning cards, watch review and discovery — the calls where
              quality matters most.
            </p>
            {reachableProviders(keys)
              .filter((p) => p.learningModel)
              .map((p) => (
                <div key={p.id} className="flex items-center gap-2 text-sm">
                  <span className="w-28 shrink-0 text-muted">{p.name}</span>
                  <ModelPicker
                    spec={p}
                    value={learning[p.id]}
                    lead="learning"
                    onChoose={(m) => chooseLearning(p.id, m)}
                  />
                </div>
              ))}
          </div>
        )}

      <p className="text-xs text-muted">
        Keys are encrypted and never shown again. To change one, add the new and
        remove the old.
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
