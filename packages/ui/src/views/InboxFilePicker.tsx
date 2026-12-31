import type { ImmersionInbox } from "../lib/immersionInbox";

type Attempt = { file: File; at: number };
export type FailedFile = Attempt & { message: string };

export default function InboxFilePicker({
  busy,
  store,
  run,
  failed,
  setFailed,
}: {
  busy: boolean;
  store: ImmersionInbox;
  run: (action: () => Promise<void>) => Promise<void>;
  failed?: FailedFile;
  setFailed: (failure: FailedFile | undefined) => void;
}) {
  function save({ file, at }: Attempt) {
    void run(async () => {
      try {
        await store.add(file, at);
        setFailed(undefined);
      } catch (error) {
        const message =
          error instanceof Error && error.name !== "NotReadableError"
            ? error.message
            : "Could not read the file. Check that it is available here.";
        setFailed({ file, at, message });
      }
    });
  }

  if (failed) {
    const name = failed.file.name;
    return (
      <div>
        <p role="alert">
          {name} was not saved. {failed.message} Retry before closing the inbox.
        </p>
        <article>
          <button
            disabled={busy}
            aria-label={"Retry " + name}
            onClick={() => save(failed)}
          >
            Retry
          </button>
          <button
            disabled={busy}
            aria-label={"Remove " + name}
            onClick={() => setFailed(undefined)}
          >
            Remove
          </button>
        </article>
      </div>
    );
  }
  return (
    <label>
      Choose a file
      <input
        type="file"
        disabled={busy}
        accept={
          ".txt,.srt,.vtt,.md,.pdf,.png,.jpg,.jpeg," +
          ".wav,.mp3,.m4a,.ogg,.flac"
        }
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) save({ file, at: Date.now() });
        }}
      />
    </label>
  );
}
