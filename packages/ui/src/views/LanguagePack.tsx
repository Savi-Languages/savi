import { useEffect, useState } from "react";
import { langName } from "../lib/appLang";
import "./languagePack.css";

type Status = { bytes: number; ready: boolean };
export type LanguagePackClient = (
  lang: string,
  download: boolean,
) => Promise<Status | null>;

interface Props {
  client: LanguagePackClient;
  lang: string;
  settings: boolean;
  openExternal?(url: string): void;
}

export default function LanguagePack(props: Props) {
  return <Pack key={props.lang} {...props} />;
}

function Pack({ client, lang, settings, openExternal }: Props) {
  const [pack, setPack] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [later, setLater] = useState(false);

  useEffect(() => {
    let current = true;
    client(lang, false).then(
      (result) => {
        if (current) setPack(result);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [client, lang]);

  async function retry() {
    setBusy(true);
    setFailed(false);
    try {
      setPack(await client(lang, pack !== null));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (!pack && !failed && !busy) return null;
  if (!settings && (pack?.ready || later)) return null;
  const size = pack && (pack.bytes / 1_000_000).toFixed(1);
  const label = langName(lang) + " word forms";
  let message =
    "Download from GitHub to enable local word analysis. " +
    "Ambient vocabulary won’t be recorded until the pack is ready.";
  if (pack?.ready) message = "Ready offline on this computer.";
  if (busy) message = pack ? "Downloading and verifying…" : "Checking…";
  if (failed)
    message = pack
      ? "Pack unavailable. Check your connection and disk space, then retry."
      : "Could not check the local pack.";
  return (
    <aside aria-label={label} className="coast-pack" data-notice={!settings}>
      <strong>{label}</strong>
      <div role="status">{message}</div>
      {settings && pack && openExternal && (
        <small>
          <button
            type="button"
            onClick={() =>
              openExternal("https://github.com/michmech/lemmatization-lists")
            }
          >
            Lemmatization Lists
          </button>{" "}
          © Michal Boleslav Měchura ·{" "}
          <button
            type="button"
            onClick={() =>
              openExternal("https://opendatacommons.org/licenses/odbl/1-0/")
            }
          >
            ODbL 1.0
          </button>
        </small>
      )}
      {!pack?.ready && (
        <div className="coast-pack-actions">
          <button type="button" disabled={busy} onClick={retry}>
            {failed ? "Retry" : pack ? "Download · " + size + " MB" : "Check"}
          </button>
          {!settings && (
            <button type="button" onClick={() => setLater(true)}>
              Later
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
