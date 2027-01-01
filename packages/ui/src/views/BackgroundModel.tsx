import { useCallback, useEffect, useRef, useState } from "react";

export type SpeechModelInfo = {
  state:
    | "missing"
    | "unsupported"
    | "missingCustom"
    | "external"
    | "installed"
    | "installing"
    | "cancelling"
    | "noSpace"
    | "unknownSpace"
    | "restart"
    | "invalid";
  bytes: number;
  freeBytes: number | null;
  installId?: string | null;
};

type Action = "status" | "install" | "remove" | "cancel";
export type SpeechModelClient = (action: Action) => Promise<SpeechModelInfo>;

const explanation: Record<SpeechModelInfo["state"], string> = {
  missing: "Download once from Hugging Face to use background listening.",
  unsupported: "Background listening is unsupported on this computer.",
  missingCustom: "The configured file is missing. Check the local model path.",
  external: "Using a local file. Manage this file outside Soak.",
  installed: "Installed on this computer. Listening has a separate switch.",
  installing: "Downloading and verifying the model…",
  cancelling: "Cancelling the download and clearing temporary files…",
  noSpace: "Free up space for the model, then check again.",
  unknownSpace: "Soak couldn’t check free space. Check the storage drive.",
  restart: "Model removed. Restart Soak to release it from memory.",
  invalid: "Soak couldn’t verify the model file. Check the model directory.",
};

export function useBackgroundModel(client?: SpeechModelClient) {
  const [info, setInfo] = useState<SpeechModelInfo>();
  const [pending, setPending] = useState<Action>();
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const run = useCallback(
    async (action: Action) => {
      if (!client) return;
      const id = ++request.current;
      setFailed(false);
      setPending(action);
      try {
        const next = await client(action);
        if (id === request.current) setInfo(next);
      } catch {
        if (id === request.current) {
          setInfo(undefined);
          setFailed(true);
        }
      } finally {
        if (id === request.current) setPending(undefined);
      }
    },
    [client],
  );

  useEffect(() => {
    setInfo(undefined);
    void run("status");
    return () => {
      request.current++;
    };
  }, [run]);
  // Reopening Settings can find a transfer that started on the last visit.
  // Status is local. Only an explicit install may contact the model host.
  useEffect(() => {
    if (pending || !["installing", "cancelling"].includes(info?.state ?? ""))
      return;
    const handle = setTimeout(() => void run("status"), 1000);
    return () => clearTimeout(handle);
  }, [info, pending, run]);

  const ready = info?.state === "installed" || info?.state === "external";
  return { info, pending, run, failed, ready: !client || (ready && !pending) };
}

export function BackgroundModel({
  status,
  listening,
}: {
  status: ReturnType<typeof useBackgroundModel>;
  listening: boolean;
}) {
  const { info, pending, run, failed } = status;
  const [confirm, ask] = useState(false);
  useEffect(() => {
    if (listening || info?.state !== "installed") ask(false);
  }, [listening, info]);
  const state =
    pending === "install"
      ? "installing"
      : pending === "cancel"
        ? "cancelling"
        : info?.state;
  const external = state === "external" || state === "missingCustom";
  const check = (
    <button className="settings-key-trigger" onClick={() => void run("status")}>
      Check again
    </button>
  );

  return (
    <section className="settings-item" aria-label="Background speech model">
      <strong>
        {external ? "Local speech model" : "Whisper Small · MIT license"}
      </strong>
      <p className="text-sm text-muted" role="status">
        {failed
          ? "Model action failed. Check the connection and available space."
          : pending === "remove"
            ? "Removing the model…"
            : state
              ? explanation[state]
              : "Checking this computer…"}
      </p>
      {info && !external && (
        <p className="text-sm text-muted">
          {Math.ceil(info.bytes / 1048576)} MiB
          {info.freeBytes !== null &&
            " · " +
              Math.floor(info.freeBytes / 1048576).toLocaleString("en-US") +
              " MiB free"}
          <br />
          Requires 64-bit Windows (build 20348+) or macOS 14.4+ and about 852 MB
          of working memory.
        </p>
      )}
      {failed && check}
      {(state === "noSpace" || state === "unknownSpace") && check}
      {state === "missing" && (
        <>
          <p className="text-sm text-muted">
            Installing won’t start listening or change your sync settings.
          </p>
          <button
            className="settings-key-trigger"
            disabled={!!pending || listening}
            onClick={() => void run("install")}
          >
            Download Whisper Small
          </button>
        </>
      )}
      {state === "installing" && (
        <button
          className="settings-key-trigger"
          onClick={() => void run("cancel")}
        >
          Cancel download
        </button>
      )}
      {state === "installed" &&
        !pending &&
        (listening ? (
          <p className="text-sm text-muted">
            Turn off listening before removing the model.
          </p>
        ) : confirm ? (
          <>
            <p>Remove the model for everyone on this computer?</p>
            <button
              className="settings-key-trigger"
              onClick={() => {
                ask(false);
                void run("remove");
              }}
            >
              Confirm removal
            </button>
            <button className="settings-key-trigger" onClick={() => ask(false)}>
              Keep model
            </button>
          </>
        ) : (
          <button className="settings-key-trigger" onClick={() => ask(true)}>
            Remove model
          </button>
        ))}
      {!status.ready && (
        <p className="text-sm text-muted">
          Search and review work without this model.
        </p>
      )}
    </section>
  );
}
