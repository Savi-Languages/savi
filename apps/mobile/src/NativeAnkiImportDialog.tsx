import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import ReadingDialog from "../../../packages/ui/src/views/ReadingDialog";
import { api } from "../../../packages/ui/src/lib/instances";
import {
  readAnkiCollectionFile,
  type AnkiCollectionSource,
} from "./ankiCollectionFile";
import {
  cancelAnkiImport,
  finishAnkiImport,
  getAnkiImportRequest,
  subscribeAnkiImport,
} from "./ankiImportRequest";
export default function NativeAnkiImportDialog({ owner }: { owner: string }) {
  const request = useSyncExternalStore(
    subscribeAnkiImport,
    getAnkiImportRequest,
  );
  useEffect(() => () => cancelAnkiImport(), [owner]);
  useEffect(() => {
    if (request && request.token !== api.token) cancelAnkiImport(request.id);
  }, [request, owner]);
  return request && request.token === api.token ? (
    <ImportDialog key={request.id} id={request.id} />
  ) : null;
}
function ImportDialog({ id }: { id: string }) {
  const [source, setSource] = useState<AnkiCollectionSource | null>(null),
    [name, setName] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [complete, setComplete] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  async function choose(file: File) {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError("");
    setSource(null);
    setComplete(false);
    setName(file.name);
    try {
      const value = await readAnkiCollectionFile(file, controller.signal);
      if (value.observedAtMs > Date.now() + 60000)
        throw Error(
          "This collection has a future evidence date. Check its clock " +
            "before using it.",
        );
      controller.signal.throwIfAborted();
      setSource(value);
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  const cardCount =
    source?.notes.reduce((n, note) => n + note.cards.length, 0) ?? 0;
  return (
    <ReadingDialog
      title="Import Anki evidence"
      onClose={() => cancelAnkiImport(id)}
      footer={
        <button
          disabled={!source || !complete || busy}
          onClick={() => source && finishAnkiImport(id, source)}
        >
          Use this Anki evidence
        </button>
      }
    >
      <p>
        In AnkiMobile, use Add/Export to share your full collection, then save
        it to Files. Choose the collection export here. Leave media out when
        that option is available.
      </p>
      <label className="block">
        Anki collection file
        <input
          type="file"
          accept=".colpkg,.apkg,application/octet-stream"
          className={
            "block w-full py-2 file:mr-3 file:rounded-lg file:border " +
            "file:border-border file:bg-surface-2 file:px-4 file:py-3"
          }
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void choose(file);
            event.target.value = "";
          }}
        />
      </label>
      {busy && <p role="status">Reading collection on this device…</p>}
      {error && <p role="alert">{error}</p>}
      {source && (
        <>
          <p>
            {name}: {source.notes.length.toLocaleString()}{" "}
            {source.notes.length === 1 ? "note" : "notes"} and{" "}
            {cardCount.toLocaleString()} {cardCount === 1 ? "card" : "cards"}.
          </p>
          <p>
            Evidence date: {new Date(source.observedAtMs).toLocaleString()}.
            This uses the last recorded collection change, which can be older
            than the export.
          </p>
          <label className="flex items-start gap-3">
            <input
              type="checkbox"
              checked={complete}
              onChange={(event) => setComplete(event.target.checked)}
            />
            <span>This export contains my full current Anki collection.</span>
          </label>
        </>
      )}
      <p>
        Cleaned study text is analyzed online before compact evidence is saved.
        Card answers, media and the collection file stay on this device. Cards
        and scheduling are not changed.
      </p>
      <p>
        This is an export snapshot. It does not keep a live connection to
        AnkiMobile. Import a new export after studying there.
      </p>
    </ReadingDialog>
  );
}
