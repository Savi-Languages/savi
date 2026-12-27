import ReadingDialog from "./ReadingDialog";
import LoadingLabel from "./LoadingLabel";
import { useId, useRef, useState } from "react";
import { AI_PROVIDERS, findProvider } from "../lib/aiProviders";
import { api } from "../lib/instances";
import { type SaviError, toSaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";

export function ProviderKeyForm({
  kind,
  onSaved,
}: {
  kind: "ai" | "subtitle";
  onSaved(): void;
}) {
  const formId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState(AI_PROVIDERS[0].id);
  const [key, setKey] = useState("");
  const [label, setLabel] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);
  const [status, setStatus] = useState("");
  const ai = kind === "ai";

  function close() {
    setKey("");
    setLabel("");
    setError(null);
    setOpen(false);
    trigger.current?.focus();
  }
  async function save() {
    const trimmed = key.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api.addApiKey({
        provider: ai ? provider : "opensubtitles",
        key: trimmed,
        label: label.trim() || undefined,
      });
      close();
      setStatus("Key added.");
      onSaved();
    } catch (e) {
      setError(
        toSaviError(e, {
          component: "ui.providerKeyForm",
          code: "save_failed",
        }),
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="settings-key-editor">
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={formId}
        aria-disabled={saving}
        className="settings-key-trigger"
        onClick={() => {
          if (saving) return;
          setStatus("");
          if (open) close();
          else setOpen(true);
        }}
      >
        {ai ? "Add AI key" : "Add subtitle key"}
      </button>
      <div id={formId} hidden={!open}>
        {open && (
          <ReadingDialog
            footer={
              <div className="settings-key-actions">
                <button
                  form={formId + "-entry"}
                  type="submit"
                  disabled={saving || !key.trim()}
                >
                  {saving ? <LoadingLabel>Saving…</LoadingLabel> : "Save key"}
                </button>
                <button type="button" disabled={saving} onClick={close}>
                  Cancel
                </button>
              </div>
            }
            title={ai ? "Add connection" : "Add subtitle key"}
            onClose={() => {
              if (!saving) close();
            }}
          >
            <form
              id={formId + "-entry"}
              className="settings-key-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              {ai && (
                <label>
                  Provider
                  <select
                    value={provider}
                    disabled={saving}
                    onChange={(e) => setProvider(e.target.value)}
                  >
                    {AI_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Label
                <input
                  placeholder="Optional"
                  aria-label="Label (optional)"
                  value={label}
                  disabled={saving}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              <label>
                {ai ? "API key" : "OpenSubtitles API key"}
                <input
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={key}
                  disabled={saving}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
              <p className="text-sm text-muted">
                {ai
                  ? `Get a key from ${findProvider(provider)?.keysUrl}. ` +
                    "Soak encrypts your key and displays a masked identifier."
                  : "Use a key from the OpenSubtitles API consumers page."}
              </p>
              {error && <FaultNotice fault={error} />}
            </form>
          </ReadingDialog>
        )}
      </div>
      <span role="status" className="text-sm text-muted">
        {status}
      </span>
    </div>
  );
}

export function RemoveProviderKey({
  id,
  name,
  beforeRemove,
  onRemoved,
}: {
  id: string;
  name: string;
  beforeRemove?(): Promise<void>;
  onRemoved(): void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await beforeRemove?.();
      await api.deleteApiKey(id);
      setConfirming(false);
      onRemoved();
    } catch (e) {
      setError(
        toSaviError(e, {
          component: "ui.removeProviderKey",
          code: "save_failed",
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-key-removal">
      <div className="settings-key-actions">
        <button
          type="button"
          ref={trigger}
          disabled={busy}
          aria-label={`${confirming ? "Confirm removal of" : "Remove"} ${name}`}
          onClick={() => (confirming ? void remove() : setConfirming(true))}
        >
          {busy ? (
            <LoadingLabel>Removing…</LoadingLabel>
          ) : confirming ? (
            "Confirm removal"
          ) : (
            "Remove"
          )}
        </button>
        {confirming && (
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirming(false);
              setError(null);
              trigger.current?.focus();
            }}
          >
            Cancel
          </button>
        )}
      </div>
      {error && <FaultNotice fault={error} />}
    </div>
  );
}
