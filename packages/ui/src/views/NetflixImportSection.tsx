import { useNetflixImport } from "./netflixImport/useNetflixImport";
import "../coast/history-import.css";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import LoadingLabel from "./LoadingLabel";

import NetflixImportPreview from "./NetflixImportPreview";
import { api } from "../lib/instances";

import { LANGS, langName } from "../lib/appLang";
import { importAccount, type DateOrder } from "../lib/netflixImport";

import MediaIdentityPicker from "./MediaIdentityPicker";

import FaultNotice from "./FaultNotice";

const languages = new Intl.DisplayNames(["en"], { type: "language" });
const zones = Intl.supportedValuesOf?.("timeZone") ?? [];

export default function NetflixImportSection({
  page = false,
}: {
  page?: boolean;
}) {
  const { selection, previewState, actions, feedback } = useNetflixImport();
  const {
    profile,
    setProfile,
    order,
    setOrder,
    lang,
    pickedLanguage,
    setLang,
    zoneList,
    zone,
    setZone,
    filename,
    setCsv,
    setFilename,
    fileSelection,
    csv,
    reset,
  } = selection;
  const {
    rows,
    showPreview,
    checking,
    revision,
    ready,
    setMatching,
    matching,
  } = previewState;
  const {
    preview,
    importRows,
    updateIdentities,
    updateIdentity,
    setRows,
    options,
    ai,
  } = actions;
  const { busy, status, fault, errors, setErrors } = feedback;
  const input =
    "min-h-11 min-w-0 max-w-full rounded-[10px] border border-border " +
    "bg-surface-2 px-3 text-base text-text";
  return (
    <section
      className="coast-history-import"
      aria-label="Import Netflix history"
    >
      {!page && <h2 className="font-medium">Import Netflix history</h2>}
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          Netflix profile
          <input
            className={input}
            placeholder="Use the same name each time"
            value={profile}
            onChange={(e) => {
              reset();
              setProfile(e.target.value);
            }}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            Date format
            <select
              className={`savi-select ${input}`}
              value={order}
              onChange={(e) => {
                reset();
                setOrder(e.target.value as DateOrder);
              }}
            >
              <option value="mdy">Month / day / year</option>
              <option value="dmy">Day / month / year</option>
              <option value="ymd">Year / month / day</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Language you watched
            <select
              className={`savi-select ${input}`}
              value={lang}
              onChange={(e) => {
                pickedLanguage.current = true;
                reset();
                setLang(e.target.value);
              }}
            >
              {LANGS.map((code) => (
                <option key={code} value={code}>
                  {languages.of(code) ?? langName(code)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="flex flex-col gap-1 text-sm">
          Time zone
          <input
            className={input}
            list={zoneList}
            value={zone}
            onChange={(e) => {
              reset();
              setZone(e.target.value);
            }}
          />
        </label>
        <datalist id={zoneList}>
          {zones.map((id) => (
            <option key={id} value={id} />
          ))}
        </datalist>
        <div className="coast-activity-file">
          <Icon name="media" />
          <strong>Viewing activity</strong>
          <p>
            Choose records watched in one language. Runtime is estimated by date
            and won’t affect your vocabulary or review queue.
          </p>
          <label className="coast-sheet-done">
            <Icon name="copies" size={18} />
            {filename ? "Change CSV" : "Choose a CSV"}
            <input
              aria-label="Viewing activity CSV"
              className="sr-only"
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                reset();
                setCsv("");
                setFilename("");
                const selection = ++fileSelection.current;
                const file = e.target.files?.[0];
                if (file) {
                  if (file.size > 10_000_000) {
                    setErrors(["Choose a CSV smaller than 10 MB."]);
                    return;
                  }
                  void file
                    .text()
                    .then((text) => {
                      if (selection !== fileSelection.current) return;
                      setFilename(file.name);
                      if (!text.trim()) {
                        setErrors(["Choose a CSV with viewing activity."]);
                        return;
                      }
                      setCsv(text);
                    })
                    .catch(() => {
                      if (selection === fileSelection.current)
                        setErrors(["Could not read the file."]);
                    });
                }
              }}
            />
          </label>
          {filename && <p role="status">{filename}</p>}
          <a
            className="flex min-h-11 items-center text-sm text-accent"
            href="https://help.netflix.com/en/node/101917"
            target="_blank"
            rel="noreferrer"
          >
            How to download viewing activity
          </a>
        </div>
        {csv && (
          <button
            type="button"
            className="coast-sheet-done"
            disabled={!csv || !profile.trim()}
            onClick={() => void preview()}
          >
            Preview import
          </button>
        )}
      </fieldset>
      {status && (
        <p role="status" className="text-sm text-muted">
          {busy ? <LoadingLabel>{status}</LoadingLabel> : status}
        </p>
      )}
      {fault !== null && <FaultNotice fault={fault} />}
      {errors.length > 0 && (
        <div role="alert" className="text-sm text-muted">
          {errors.slice(0, 10).map((e, i) => (
            <p key={i}>{e}</p>
          ))}
          {errors.length > 10 && <p>{errors.length - 10} more invalid rows</p>}
        </div>
      )}
      {rows.length > 0 && (
        <>
          <button
            className="coast-sheet-done"
            onClick={() => showPreview(true)}
          >
            Check viewing history
          </button>
          {checking && (
            <ReadingDialog
              title="Check viewing history"
              page
              onClose={() => showPreview(false)}
            >
              {errors.length > 0 && <p role="alert">{errors[0]}</p>}
              <NetflixImportPreview
                key={revision.current}
                rows={rows}
                eligible={ready}
                source={[profile, langName(lang), zone].join(" · ")}
                onImport={() => void importRows()}
                busy={busy}
                onMatch={setMatching}
                onSuggest={async (group) => {
                  const generation = revision.current;
                  const ensureCurrent = () => {
                    if (
                      !options ||
                      generation !== revision.current ||
                      importAccount(api.token) !== options.account
                    )
                      throw new Error(
                        "Account or file changed. Preview the file again.",
                      );
                  };
                  ensureCurrent();
                  if (!ai.current) throw new Error("Preview the file again.");
                  const result = await ai.current(group);
                  ensureCurrent();
                  return result;
                }}
                onApplySuggestions={(suggestions) =>
                  updateIdentities(
                    suggestions.filter(
                      (s) =>
                        rows[s.index]?.status === "needs-match" &&
                        !rows[s.index]?.skip,
                    ),
                  )
                }
                onRuntime={(index, minutes) => {
                  const identity = rows[index].identity;
                  if (identity)
                    void updateIdentity(index, {
                      ...identity,
                      runtimeMinutes: minutes,
                    });
                }}
                onRuntimeBatch={(indices, minutes) => {
                  void updateIdentities(
                    indices.flatMap((index) => {
                      const r = rows[index];
                      return r?.identity &&
                        r.status === "needs-runtime" &&
                        !r.skip
                        ? [
                            {
                              index,
                              identity: {
                                ...r.identity,
                                runtimeMinutes: minutes,
                              },
                              onlyMissingRuntime: true,
                            },
                          ]
                        : [];
                    }),
                  );
                }}
                onSkip={(index, skip) =>
                  setRows((prev) =>
                    prev.map((r, i) => (i === index ? { ...r, skip } : r)),
                  )
                }
                onOverrideCapture={(index, overrideCapture) =>
                  setRows((prev) =>
                    prev.map((r, i) =>
                      i === index ? { ...r, overrideCapture } : r,
                    ),
                  )
                }
              />
              {matching !== null && rows[matching] && (
                <MediaIdentityPicker
                  key={matching}
                  initialTitle={rows[matching].row.title}
                  onChoose={(identity) =>
                    void updateIdentity(matching, identity)
                  }
                  onCancel={() => setMatching(null)}
                />
              )}
              {status && <p role="status">{status}</p>}
              <p className="text-xs text-muted">
                Unresolved rows remain here until matched. Confirmed show
                choices are reused when you preview again. Already imported or
                captured rows are skipped.
              </p>
            </ReadingDialog>
          )}
        </>
      )}
    </section>
  );
}
