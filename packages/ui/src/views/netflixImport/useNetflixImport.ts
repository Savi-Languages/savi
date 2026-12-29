import { createNetflixAi } from "../../lib/netflixAi";

import {
  viewingRecords,
  type NetflixPreviewRow as PreviewRow,
} from "../../lib/netflixPreview";
import { createNetflixResolver } from "../../lib/netflixResolver";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, daemonApi, queue } from "../../lib/instances";
import { toSaviError } from "../../lib/saviError";
import { useAppLang } from "../../lib/appLang";
import { currentTimeZone } from "../../lib/localDays";
import {
  readIdentity,
  resolveIdentity,
  saveIdentity,
  validIdentity,
  type MediaIdentity,
} from "../../lib/mediaIdentity";
import {
  buildImportedSessions,
  classifyImport,
  importAccount,
  importAnchor,
  importRowId,
  parseNetflixCsv,
  type DateOrder,
  type ImportOptions,
} from "../../lib/netflixImport";
import type { EngagementSessionPayload } from "../../lib/types";

import type { SaviError } from "../../lib/saviError";

const DAY = 86_400_000;

export function useNetflixImport() {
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
  return {
    selection: {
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
    },
    previewState: {
      rows,
      showPreview,
      checking,
      revision,
      ready,
      setMatching,
      matching,
    },
    actions: {
      preview,
      importRows,
      updateIdentities,
      updateIdentity,
      setRows,
      options,
      ai,
    },
    feedback: { busy, status, fault, errors, setErrors },
  };
}
