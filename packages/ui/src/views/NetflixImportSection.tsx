import "../coast/history-import.css";
import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
import LoadingLabel from "./LoadingLabel";
import { createNetflixAi } from "../lib/netflixAi";
import NetflixImportPreview from "./NetflixImportPreview";
import {
  viewingRecords,
  type NetflixPreviewRow as PreviewRow,
} from "../lib/netflixPreview";
import { createNetflixResolver } from "../lib/netflixResolver";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, daemonApi, queue } from "../lib/instances";
import { toSaviError } from "../lib/saviError";
import { LANGS, langName, useAppLang } from "../lib/appLang";
import { currentTimeZone } from "../lib/localDays";
import {
  readIdentity,
  resolveIdentity,
  saveIdentity,
  validIdentity,
  type MediaIdentity,
} from "../lib/mediaIdentity";
import {
  buildImportedSessions,
  classifyImport,
  importAccount,
  importAnchor,
  importRowId,
  parseNetflixCsv,
  type DateOrder,
  type ImportOptions,
} from "../lib/netflixImport";
import type { EngagementSessionPayload } from "../lib/types";
import MediaIdentityPicker from "./MediaIdentityPicker";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";

const DAY = 86_400_000;
const languages = new Intl.DisplayNames(["en"], { type: "language" });
const zones = Intl.supportedValuesOf?.("timeZone") ?? [];

export default function NetflixImportSection({
  page = false,
}: {
  page?: boolean;
}) {
  const appLang = useAppLang();
  const [lang, setLang] = useState(appLang);
  const pickedLanguage = useRef(false);
  const [profile, setProfile] = useState("");
  const [order, setOrder] = useState<DateOrder>("mdy");
  const [zone, setZone] = useState(currentTimeZone);
  const zoneList = useId();
  const [filename, setFilename] = useState("");
  const [csv, setCsv] = useState("");
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  // Row-level parse messages are strings; a THROWN failure is a fault, and
  // mixing the two in one array loses the fault's detail.
  const [fault, setFault] = useState<SaviError | null>(null);
  const [history, setHistory] = useState<EngagementSessionPayload[]>([]);
  const [captureMap, setCaptureMap] = useState<Record<string, MediaIdentity>>(
    {},
  );
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [checking, showPreview] = useState(false);
  const [matching, setMatching] = useState<number | null>(null);
  const revision = useRef(0);
  const fileSelection = useRef(0);
  const ai = useRef<ReturnType<typeof createNetflixAi> | null>(null);
  const reset = useCallback(() => {
    revision.current++;
    ai.current = null;
    setRows([]);
    setOptions(null);
    setMatching(null);
    setStatus("");
    setErrors([]);
    setFault(null);
  }, []);
  useEffect(() => {
    if (!pickedLanguage.current && appLang !== lang) {
      reset();
      setLang(appLang);
    }
  }, [appLang, lang, reset]);
  const input =
    "min-h-11 min-w-0 max-w-full rounded-[10px] border border-border " +
    "bg-surface-2 px-3 text-base text-text";
  const optionsNow = (): ImportOptions => ({
    account: importAccount(api.token),
    profile,
    lang,
    timeZone: zone,
    now: Date.now(),
  });

  const preview = async () => {
    const generation = ++revision.current;
    ai.current = null;
    setBusy(true);
    setErrors([]);
    setFault(null);
    setStatus("Checking viewing history…");
    setRows([]);
    try {
      const opts = optionsNow();
      if (!profile.trim())
        throw new Error(
          "Enter the Netflix profile name. Use the same name for future " +
            "imports.",
        );
      const parsed = parseNetflixCsv(csv, order);
      const pending = await queue.pendingNetflixImports(opts.account);
      const settings = (await api.getSettings()).settings;
      const map: Record<string, MediaIdentity> = {};
      const stored = settings.mediaIdentity?.value;
      if (stored && typeof stored === "object")
        for (const record of Object.values(stored)) {
          const r = record as {
            source?: string;
            schema?: number;
            identity?: unknown;
          };
          if (
            r.schema === 1 &&
            typeof r.source === "string" &&
            validIdentity(r.identity)
          )
            map[r.source] = r.identity;
        }
      const windows = new Set<number>();
      for (const row of parsed.rows) {
        const at = importAnchor(row.date, zone).at;
        for (const x of [at - 2 * DAY, at, at + 2 * DAY])
          windows.add(Math.floor(x / (28 * DAY)) * 28 * DAY);
      }
      const events: EngagementSessionPayload[] = [];
      for (const fromMs of windows) {
        if (generation !== revision.current) return;
        const result = await api.getJson<{
          sessions: EngagementSessionPayload[];
        }>(`/v2/history/sessions?fromMs=${fromMs}&toMs=${fromMs + 28 * DAY}`);
        events.push(...result.sessions);
      }
      // Reuse captured metadata where available; an unavailable library never
      // becomes a guessed match.
      const captureSources = new Set(
        events
          .filter((s) => /^(watch|listen):/.test(s.source ?? ""))
          .map((s) => s.source!.replace(/^(watch|listen):/, "")),
      );
      const cache = new Map<string, Promise<unknown>>();
      const cachedApi = {
        getJson<T>(path: string): Promise<T> {
          if (generation !== revision.current)
            return Promise.reject(new Error("Preview changed"));
          if (!cache.has(path))
            cache.set(
              path,
              api.getJson(path).catch((error) => {
                cache.delete(path);
                throw error;
              }),
            );
          return cache.get(path) as Promise<T>;
        },
      };
      if (daemonApi.hasBaseUrl) {
        const library = await daemonApi
          .getEpisodes()
          .catch(() => ({ episodes: [] }));
        for (const episode of library.episodes) {
          const source = [...captureSources].find(
            (s) =>
              s.replace(/[^a-z0-9]/gi, "").toLowerCase() ===
              (episode.captureId ?? "")
                .replace(/[^a-z0-9]/gi, "")
                .toLowerCase(),
          );
          if (!source || map[source]) continue;
          try {
            const identity = await resolveIdentity(
              cachedApi,
              episode.show ? `${episode.show}/${episode.title}` : episode.id,
            );
            if (identity) map[source] = identity;
          } catch {
            /* uncertain captures are listed for explicit review */
          }
        }
      }
      const resolveNetflix = createNetflixResolver(
        cachedApi,
        Object.entries(map)
          .filter(([source]) => source.startsWith("netflix-title:"))
          .map(([source, identity]) => ({
            title: source.slice("netflix-title:".length),
            identity,
          })),
      );
      const resolved = new Map<string, MediaIdentity | null>();
      const result: PreviewRow[] = [];
      let unavailable = 0;
      for (const row of parsed.rows) {
        if (generation !== revision.current) return;
        const resolutionKey = JSON.stringify([row.title, row.date]);
        if (!resolved.has(resolutionKey)) {
          let identity = await readIdentity(
            settings,
            `netflix-title:${row.title}`,
          );
          if (!identity)
            try {
              identity = await resolveNetflix(row.title, row.date);
            } catch {
              // Incomplete metadata cannot establish a unique match.
              unavailable++;
            }
          resolved.set(resolutionKey, identity);
        }
        const identity = resolved.get(resolutionKey)!;
        result.push({
          row,
          identity,
          status: await classifyImport(
            row,
            identity,
            events,
            map,
            opts,
            pending,
          ),
        });
        if (result.length % 25 === 0)
          setStatus(
            `Checked ${result.length} of ${parsed.rows.length} records…`,
          );
      }
      if (generation !== revision.current) return;
      if (importAccount(api.token) !== opts.account)
        throw new Error("Account changed. Preview the file again.");
      const ensureCurrent = () => {
        if (
          generation !== revision.current ||
          importAccount(api.token) !== opts.account
        )
          throw new Error("Account or file changed. Preview the file again.");
      };
      ai.current = createNetflixAi({
        getJson: async <T,>(path: string) => {
          ensureCurrent();
          const result = await cachedApi.getJson<T>(path);
          ensureCurrent();
          return result;
        },
        postJson: async <T,>(path: string, body: unknown) => {
          ensureCurrent();
          const result = await api.postJson<T>(path, body);
          ensureCurrent();
          return result;
        },
      });
      setRows(result);
      showPreview(true);
      setHistory(events);
      setCaptureMap(map);
      setOptions(opts);
      setErrors(parsed.errors.map((e) => `Row ${e.line}: ${e.message}`));
      setStatus(
        `${viewingRecords(result.length)} checked. Review matches and ` +
          "runtime estimates before importing." +
          (unavailable
            ? ` Metadata was unavailable for ${unavailable} records; ` +
              "preview again to retry those lookups."
            : ""),
      );
    } catch (e) {
      if (generation === revision.current)
        setFault(
          toSaviError(e, {
            component: "ui.netflixImportSection",
            code: "load_failed",
          }),
        );
    } finally {
      setBusy(false);
    }
  };
  const updateIdentities = async (
    changes: {
      index: number;
      identity: MediaIdentity;
      onlyMissingRuntime?: boolean;
    }[],
  ) => {
    if (!options || importAccount(api.token) !== options.account) return;
    const generation = revision.current;
    const account = options.account;
    const ensureCurrent = () => {
      if (
        generation !== revision.current ||
        importAccount(api.token) !== account
      )
        throw new Error("Account or file changed. Preview the file again.");
    };
    setBusy(true);
    try {
      let next = rows;
      const pending = await queue.pendingNetflixImports(account);
      for (const { index, identity: proposed, onlyMissingRuntime } of changes) {
        const identity = await saveIdentity(
          {
            putSetting: async (...args: Parameters<typeof api.putSetting>) => {
              ensureCurrent();
              const result = await api.putSetting(...args);
              ensureCurrent();
              return result;
            },
          },
          `netflix-title:${rows[index].row.title}`,
          proposed,
        );
        next = await Promise.all(
          next.map(async (r) =>
            r.row.title === rows[index].row.title &&
            r.status !== "queued" &&
            r.status !== "already-imported" &&
            (!onlyMissingRuntime || (r.status === "needs-runtime" && !r.skip))
              ? {
                  ...r,
                  identity,
                  status: await classifyImport(
                    r.row,
                    identity,
                    history,
                    captureMap,
                    options,
                    pending,
                  ),
                }
              : r,
          ),
        );
        ensureCurrent();
      }
      setRows(next);
      setMatching(null);
    } catch (e) {
      setFault(
        toSaviError(e, {
          component: "ui.netflixImportSection",
          code: "save_failed",
        }),
      );
    } finally {
      setBusy(false);
    }
  };
  const updateIdentity = (index: number, identity: MediaIdentity) =>
    updateIdentities([{ index, identity }]);
  const importRows = async () => {
    if (!options) return;
    setBusy(true);
    setFault(null);
    const submitted = new Map<PreviewRow["row"], string>();
    try {
      if (importAccount(api.token) !== options.account)
        throw new Error("Account changed. Preview the file again.");
      for (const r of rows) {
        if (
          r.skip ||
          !r.identity ||
          !(
            r.status === "ready" ||
            (["needs-capture-match", "already-captured"].includes(r.status) &&
              r.overrideCapture)
          )
        )
          continue;
        const sessions = await buildImportedSessions(
          r.row,
          r.identity,
          options,
        );
        const id = await importRowId(r.row, options);
        const event = await queue.enqueue(
          "netflixImport",
          { account: options.account, sessions },
          { id: `netflix:${id}` },
        );
        submitted.set(r.row, event.id);
      }
      await queue.drain(api, daemonApi);
      const pending = await queue.pendingNetflixImports(options.account);
      const waiting = [...submitted.values()].filter((id) =>
        pending.has(id),
      ).length;
      const imported = submitted.size - waiting;
      setStatus(
        [
          imported && `${viewingRecords(imported)} imported.`,
          waiting && `${viewingRecords(waiting)} queued for sync.`,
        ]
          .filter(Boolean)
          .join(" "),
      );
      setRows((prev) =>
        prev.map((r) => {
          const id = submitted.get(r.row);
          if (!id) return r;
          return {
            ...r,
            status: pending.has(id) ? "queued" : "already-imported",
          };
        }),
      );
    } catch (e) {
      setStatus(
        submitted.size
          ? `${viewingRecords(submitted.size)} saved. Preview again to check.`
          : "",
      );
      setFault(
        toSaviError(e, {
          component: "ui.netflixImportSection",
          code: "save_failed",
        }),
      );
    } finally {
      setBusy(false);
    }
  };
  const ready = rows.filter(
    (r) =>
      !r.skip &&
      (r.status === "ready" ||
        (["needs-capture-match", "already-captured"].includes(r.status) &&
          r.overrideCapture)),
  ).length;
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
