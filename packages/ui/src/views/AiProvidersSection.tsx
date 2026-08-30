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
  acceptsModel,
  effectiveModel,
  findProvider,
  inPrecedenceOrder,
  isAiProvider,
  providerName,
} from "../lib/aiProviders";
import { describeError } from "../lib/api";
import { api } from "../lib/instances";
import type { UserApiKey } from "../lib/types";

export default function AiProvidersSection() {
  const [keys, setKeys] = useState<UserApiKey[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [provider, setProvider] = useState(AI_PROVIDERS[0].id);
  const [newKey, setNewKey] = useState("");
  const [model, setModel] = useState("");
  const [adding, setAdding] = useState(false);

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
        model: acceptsModel(provider) && model.trim() !== "" ? model.trim() : undefined,
      })
      .then(() => {
        setNewKey("");
        setModel("");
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
          Optional. Add a key and Savi spends yours before its own — for scene practice,
          glossing, translation and card enrichment alike. Useful if you want a stronger model
          than the default, or your own billing. The most recently added key goes first; the
          others back it up if it fails.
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
              {acceptsModel(key.provider) && (
                <span className="text-muted">{effectiveModel(key)}</span>
              )}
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
        {acceptsModel(provider) && (
          <input
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={spec ? `model (default ${spec.defaultModel})` : "model"}
            className="w-56 rounded-md border border-border bg-bg px-3 py-1.5 text-sm text-text"
          />
        )}
        <button
          type="submit"
          disabled={adding || newKey.trim() === ""}
          className="rounded-[10px] border border-border px-3 py-1.5 text-sm text-text transition-colors hover:border-accent hover:text-accent disabled:opacity-50"
        >
          {adding ? "Adding…" : "Add"}
        </button>
      </form>

      {spec && (
        <p className="text-xs text-muted">
          Get a key at {spec.keysUrl}
          {acceptsModel(provider) && spec.modelHint !== "" && <> · models like {spec.modelHint}</>}
        </p>
      )}
      <p className="text-xs text-muted">
        Keys are encrypted before they are stored and are never shown again — to change one, add
        the new key and remove the old.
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
