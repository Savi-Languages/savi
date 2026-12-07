import { providerName, reachableProviders } from "../lib/aiProviders";
import { useModelChoices } from "../lib/aiSettings";
import { api } from "../lib/instances";
import { useProviderKeys } from "../lib/useProviderKeys";
import FaultNotice from "./FaultNotice";
import ModelPicker from "./ModelPicker";
import { ProviderKeyForm, RemoveProviderKey } from "./ProviderKeyForm";

export default function AiProvidersSection() {
  const { keys, error, reload } = useProviderKeys("ai");
  const { choices, choose, learning, chooseLearning } = useModelChoices(api);
  const providers = reachableProviders(keys ?? []);
  const learningProviders = providers.filter((p) => p.learningModel);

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
              : "Using Savi’s keys."}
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
        <div className="settings-models">
          <h3>Default models</h3>
          {providers.map((p) => (
            <label key={p.id}>
              <span>{p.name}</span>
              <ModelPicker
                spec={p}
                value={choices[p.id]}
                onChoose={(m) => choose(p.id, m)}
              />
            </label>
          ))}
        </div>
      )}
      {learningProviders.length > 0 && (
        <div className="settings-models">
          <h3>Learning models</h3>
          <p>For study cards, watch review and episode discovery.</p>
          {learningProviders.map((p) => (
            <label key={p.id}>
              <span>{p.name}</span>
              <ModelPicker
                spec={p}
                value={learning[p.id]}
                lead="learning"
                onChoose={(m) => chooseLearning(p.id, m)}
              />
            </label>
          ))}
        </div>
      )}
    </section>
  );
}
