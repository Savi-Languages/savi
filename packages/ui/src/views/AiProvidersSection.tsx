import { useState } from "react";
import ReadingDialog from "./ReadingDialog";
import Icon from "./Icon";
import "../coast/models.css";
import { providerName, reachableProviders } from "../lib/aiProviders";
import { useModelChoices } from "../lib/aiSettings";
import { api } from "../lib/instances";
import { useProviderKeys } from "../lib/useProviderKeys";
import FaultNotice from "./FaultNotice";
import ModelPicker from "./ModelPicker";
import { ProviderKeyForm, RemoveProviderKey } from "./ProviderKeyForm";

export default function AiProvidersSection({
  onSceneChange,
}: {
  onSceneChange?: () => void;
}) {
  const { keys, error, reload } = useProviderKeys("ai");
  const [open, show] = useState(false);
  const providers = reachableProviders(keys ?? []);

  return (
    <section
      className={
        "flex flex-col gap-3 rounded-card border border-border bg-surface p-4"
      }
    >
      <div>
        <h2 className="text-[15px] font-medium text-text">AI provider keys</h2>
        {keys && (
          <p className="text-sm text-muted">
            {keys.length
              ? "Your newest key is used first."
              : "Using Soak’s keys."}
          </p>
        )}
      </div>
      {error && (
        <div>
          <FaultNotice fault={error} />
          <button className="settings-key-trigger" onClick={reload}>
            Retry
          </button>
        </div>
      )}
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

              <RemoveProviderKey
                id={key.id}
                name={providerName(key.provider) + " " + key.key}
                onRemoved={reload}
              />
            </li>
          ))}
        </ul>
      )}
      <ProviderKeyForm kind="ai" onSaved={reload} />

      {providers.length > 0 && (
        <button className="coast-sheet-row" onClick={() => show(true)}>
          <Icon name="sliders" />
          <span>Model routing</span>
        </button>
      )}
      {open && (
        <Routing
          providers={providers}
          close={() => show(false)}
          onSceneChange={onSceneChange}
        />
      )}
    </section>
  );
}
function Routing({
  providers,
  close,
  onSceneChange,
}: {
  providers: ReturnType<typeof reachableProviders>;
  close: () => void;
  onSceneChange?: () => void;
}) {
  const [tab, setTab] = useState("Default");
  const { all, scenes, error, busy, choose, reload } = useModelChoices(
    api,
    onSceneChange,
  );
  const learning = tab === "Learning";
  const field = learning
    ? "learningModel"
    : tab === "Scenes"
      ? "scenes"
      : "model";
  const selected = field === "scenes" ? scenes : all?.[field];
  const rows = providers.filter((p) => !learning || p.learningModel);
  return (
    <ReadingDialog
      title="Model routing"
      page
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="routing-modes" role="group" aria-label="Model use">
        {["Default", "Learning", "Scenes"].map((name) => (
          <button
            key={name}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <p className="routing-hint">
        {learning
          ? "For study cards, watch review and episode discovery."
          : tab === "Scenes"
            ? "Used for conversations in situation practice."
            : "Choose a model for each provider. " +
              "The list reflects your connected keys."}
      </p>
      {error && (
        <p role="alert">
          {error}
          {!all && <button onClick={reload}>Retry</button>}
        </p>
      )}
      {busy && <p role="status">Saving model…</p>}
      {!all && !error && <p role="status">Loading models…</p>}
      {all && (
        <fieldset disabled={busy} className="settings-models routing-fields">
          {rows.map((p) => (
            <label key={p.id}>
              <span>{p.name}</span>
              <ModelPicker
                spec={p}
                value={selected?.[p.id]}
                lead={learning ? "learning" : "default"}
                onChoose={(m) => void choose(field, p.id, m)}
              />
            </label>
          ))}
          {!rows.length && <p>No connected providers support this mode.</p>}
        </fieldset>
      )}
    </ReadingDialog>
  );
}
