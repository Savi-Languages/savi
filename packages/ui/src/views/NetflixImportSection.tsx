import { createNetflixResolver } from "../lib/netflixResolver";
import { useRef, useState } from "react";
import { api, daemonApi, queue } from "../lib/instances";
import { describeError } from "../lib/api";
import { LANGS, langName, useAppLang } from "../lib/appLang";
import { currentTimeZone } from "../lib/localDays";
import { readIdentity, resolveIdentity, saveIdentity, validIdentity, type MediaIdentity } from "../lib/mediaIdentity";
import { buildImportedSessions, classifyImport, importAccount, importAnchor, importRowId, parseNetflixCsv, type DateOrder, type ImportOptions, type ImportStatus, type NetflixRow } from "../lib/netflixImport";
import type { EngagementSessionPayload } from "../lib/types";
import MediaIdentityPicker from "./MediaIdentityPicker";

interface PreviewRow { row: NetflixRow; identity: MediaIdentity | null; status: ImportStatus; overrideCapture?: boolean; skip?: boolean }
const labels: Record<ImportStatus, string> = { ready: "Ready", queued: "Queued for sync", "future-date": "Future viewing date", "needs-match": "Needs a match", "needs-runtime": "Needs runtime", "already-imported": "Already imported", "already-captured": "Already captured", "needs-capture-match": "Possible captured watch" };
const DAY = 86_400_000;
export default function NetflixImportSection() {
  const appLang = useAppLang();
  const [lang, setLang] = useState(appLang);
  const [profile, setProfile] = useState("");
  const [order, setOrder] = useState<DateOrder>("mdy");
  const [zone, setZone] = useState(currentTimeZone);
  const [csv, setCsv] = useState("");
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [history, setHistory] = useState<EngagementSessionPayload[]>([]);
  const [captureMap, setCaptureMap] = useState<Record<string, MediaIdentity>>({});
  const [options, setOptions] = useState<ImportOptions | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [matching, setMatching] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const revision = useRef(0);
  const reset = () => { revision.current++; setRows([]); setOptions(null); setMatching(null); setStatus(""); setErrors([]); setPage(0); };
  const input = "min-h-11 rounded-[10px] border border-border bg-surface-2 px-3 text-text";
  const optionsNow = (): ImportOptions => ({ account: importAccount(api.token), profile, lang, timeZone: zone, now: Date.now() });

  const preview = async () => {
    const generation = ++revision.current;
    setBusy(true); setErrors([]); setStatus("Checking viewing history…"); setRows([]);
    try {
      const opts = optionsNow();
      if (!profile.trim()) throw new Error("Enter the Netflix profile name. Use the same name for future imports.");
      const parsed = parseNetflixCsv(csv, order);
      const settings = (await api.getSettings()).settings;
      const map: Record<string, MediaIdentity> = {};
      const stored = settings.mediaIdentity?.value;
      if (stored && typeof stored === "object") for (const record of Object.values(stored)) {
        const r = record as { source?: string; schema?: number; identity?: unknown };
        if (r.schema === 1 && typeof r.source === "string" && validIdentity(r.identity)) map[r.source] = r.identity;
      }
      const windows = new Set<number>();
      for (const row of parsed.rows) {
        const at = importAnchor(row.date, zone).at;
        for (const x of [at - 2 * DAY, at, at + 2 * DAY]) windows.add(Math.floor(x / (28 * DAY)) * 28 * DAY);
      }
      const events: EngagementSessionPayload[] = [];
      for (const fromMs of windows) {
        if (generation !== revision.current) return;
        const result = await api.getJson<{ sessions: EngagementSessionPayload[] }>(`/v2/history/sessions?fromMs=${fromMs}&toMs=${fromMs + 28 * DAY}`);
        events.push(...result.sessions);
      }
      // Reuse captured metadata where available; an unavailable library never becomes a guessed match.
      const captureSources = new Set(events.filter(s => /^(watch|listen):/.test(s.source ?? "")).map(s => s.source!.replace(/^(watch|listen):/, "")));
      const cache = new Map<string, Promise<unknown>>();
      const cachedApi = { getJson<T,>(path: string): Promise<T> {
        if (generation !== revision.current) return Promise.reject(new Error("Preview changed"));
        if (!cache.has(path)) cache.set(path, api.getJson(path));
        return cache.get(path) as Promise<T>;
      } };
      if (daemonApi.hasBaseUrl) {
        const library = await daemonApi.getEpisodes().catch(() => ({ episodes: [] }));
        for (const episode of library.episodes) {
          const source = [...captureSources].find(s => s.replace(/[^a-z0-9]/gi, "").toLowerCase() === (episode.captureId ?? "").replace(/[^a-z0-9]/gi, "").toLowerCase());
          if (!source || map[source]) continue;
          try {
            const identity = await resolveIdentity(cachedApi, episode.show ? `${episode.show}/${episode.title}` : episode.id);
            if (identity) map[source] = identity;
          } catch { /* uncertain captures are listed for explicit review */ }
        }
      }
      const resolveNetflix = createNetflixResolver(cachedApi, Object.entries(map).filter(([source]) => source.startsWith("netflix-title:")).map(([source, identity]) => ({ title: source.slice("netflix-title:".length), identity })));
      const resolved = new Map<string, MediaIdentity | null>();
      const result: PreviewRow[] = [];
      let unavailable = 0;
      for (const row of parsed.rows) {
        if (generation !== revision.current) return;
        const resolutionKey = JSON.stringify([row.title, row.date]);
        if (!resolved.has(resolutionKey)) {
          let identity = await readIdentity(settings, `netflix-title:${row.title}`);
          if (!identity) try { identity = await resolveNetflix(row.title, row.date); } catch { unavailable++; /* incomplete metadata cannot establish a unique match */ }
          resolved.set(resolutionKey, identity);
        }
        const identity = resolved.get(resolutionKey)!;
        result.push({ row, identity, status: await classifyImport(row, identity, events, map, opts) });
        if (result.length % 25 === 0) setStatus(`Checked ${result.length} of ${parsed.rows.length} records…`);
      }
      if (generation !== revision.current) return;
      if (importAccount(api.token) !== opts.account) throw new Error("Account changed. Preview the file again.");
      setRows(result); setHistory(events); setCaptureMap(map); setOptions(opts); setPage(0);
      setErrors(parsed.errors.map(e => `Row ${e.line}: ${e.message}`));
      setStatus(`${result.length} viewing records checked. Review matches and runtime estimates before importing.${unavailable ? ` Metadata was unavailable for ${unavailable} records; preview again to retry those lookups.` : ""}`);
    } catch (e) { if (generation === revision.current) setErrors([describeError(e)]); }
    finally { setBusy(false); }
  };
  const updateIdentity = async (index: number, identity: MediaIdentity) => {
    if (!options || importAccount(api.token) !== options.account) return;
    const generation = revision.current;
    const account = options.account;
    const ensureCurrent = () => { if (generation !== revision.current || importAccount(api.token) !== account) throw new Error("Account or file changed. Preview the file again."); };
    try {
      identity = await saveIdentity({ putSetting: async (...args: Parameters<typeof api.putSetting>) => { ensureCurrent(); const result = await api.putSetting(...args); ensureCurrent(); return result; } }, `netflix-title:${rows[index].row.title}`, identity);
      const next = await Promise.all(rows.map(async r => r.row.title === rows[index].row.title ? { ...r, identity, status: await classifyImport(r.row, identity, history, captureMap, options) } : r));
      ensureCurrent(); setRows(next); setMatching(null);
    } catch (e) { setErrors([describeError(e)]); }
  };
  const importRows = async () => {
    if (!options) return;
    setBusy(true); setErrors([]);
    let queued = 0;
    try {
      if (importAccount(api.token) !== options.account) throw new Error("Account changed. Preview the file again.");
      for (const r of rows) {
        if (r.skip || !r.identity || !(r.status === "ready" || (["needs-capture-match", "already-captured"].includes(r.status) && r.overrideCapture))) continue;
        const sessions = await buildImportedSessions(r.row, r.identity, options);
        const id = await importRowId(r.row, options);
        await queue.enqueue("netflixImport", { account: options.account, sessions }, { id: `netflix:${id}` });
        queued++;
      }
      const drained = await queue.drain(api, daemonApi);
      setStatus(drained.remaining ? `${queued} viewing records queued. ${drained.remaining} queued items are waiting for sync.` : `${queued} viewing records imported. Existing imports and captured watches were skipped.`);
      setRows(prev => prev.map(r => !r.skip && (r.status === "ready" || (["needs-capture-match", "already-captured"].includes(r.status) && r.overrideCapture)) ? { ...r, status: drained.remaining ? "queued" : "already-imported" } : r));
    } catch (e) { setErrors([`${queued} records queued. ${describeError(e)}`]); }
    finally { setBusy(false); }
  };
  const ready = rows.filter(r => !r.skip && (r.status === "ready" || (["needs-capture-match", "already-captured"].includes(r.status) && r.overrideCapture))).length;
  return <section className="flex flex-col gap-3 rounded-card border border-border bg-surface p-4" aria-label="Import Netflix history">
    <h2 className="font-medium">Import Netflix history</h2>
    <p className="text-sm text-muted">Download your profile’s viewing activity from Netflix, then choose the CSV here. This adds estimated runtime, without changing your vocabulary or review queue.</p>
    <a className="text-sm text-accent" href="https://help.netflix.com/en/node/101917" target="_blank" rel="noreferrer">How to download viewing activity</a>
    <fieldset disabled={busy} className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">Netflix profile<input className={input} placeholder="Profile name used for this file" value={profile} onChange={e => { reset(); setProfile(e.target.value); }} /></label>
      <div className="grid gap-3 sm:grid-cols-2"><label className="flex flex-col gap-1 text-sm">Date format<select className={input} value={order} onChange={e => { reset(); setOrder(e.target.value as DateOrder); }}><option value="mdy">Month / day / year</option><option value="dmy">Day / month / year</option><option value="ymd">Year / month / day</option></select></label>
      <label className="flex flex-col gap-1 text-sm">Language you watched<select className={input} value={lang} onChange={e => { reset(); setLang(e.target.value); }}>{LANGS.map(code => <option key={code} value={code}>{langName(code)}</option>)}</select></label></div>
      <label className="flex flex-col gap-1 text-sm">Timezone for this history<input className={input} value={zone} onChange={e => { reset(); setZone(e.target.value); }} /></label>
      <p className="text-xs text-muted">Use the same profile name when importing again. Choose a file or subset watched in one language. Runtime is an estimate; repeated rows may reflect a replay or a resumed watch.</p>
      <label className="flex flex-col gap-2 text-sm">Viewing activity CSV<input type="file" accept=".csv,text/csv" onChange={e => { reset(); setCsv(""); const file = e.target.files?.[0]; if (file) { const generation = revision.current; if (file.size > 10_000_000) { setErrors(["Choose a CSV smaller than 10 MB."]); return; } void file.text().then(text => { if (generation === revision.current) setCsv(text); }).catch(() => setErrors(["Could not read the file."])); } }} /></label>
      <button type="button" className={input} disabled={!csv || !profile.trim()} onClick={() => void preview()}>Preview import</button>
    </fieldset>
    {status && <p role="status" className="text-sm text-muted">{status}</p>}
    {errors.length > 0 && <div role="alert" className="text-sm text-muted">{errors.slice(0, 10).map((e, i) => <p key={i}>{e}</p>)}{errors.length > 10 && <p>{errors.length - 10} more invalid rows</p>}</div>}
    {rows.length > 0 && <><div className="max-h-96 overflow-auto"><table className="w-full text-left text-sm"><thead><tr><th className="p-2">Viewing record</th><th className="p-2">Match / estimate</th></tr></thead><tbody>{rows.slice(page * 25, (page + 1) * 25).map((r, local) => { const index = page * 25 + local; return <tr key={index} className="border-t border-border"><td className="p-2 align-top"><div>{r.row.title}</div><div className="text-xs text-muted">{r.row.date}{r.row.ordinal ? ` · repeat ${r.row.ordinal + 1}` : ""}</div></td><td className="p-2"><div>{labels[r.status]}</div>{r.identity && <div className="text-xs text-muted">{r.identity.title}{r.identity.mediaType === "tv" ? ` S${r.identity.season}E${r.identity.episode}` : ""} · {r.identity.runtimeMinutes ?? "?"} min</div>}
      {!["already-captured", "already-imported", "queued", "future-date"].includes(r.status) && <button type="button" disabled={busy} className="min-h-10 text-accent" onClick={() => setMatching(index)}>Change match</button>}
      {r.status === "needs-runtime" && r.identity && <label className="flex flex-col gap-1">Runtime in minutes<input type="number" min={1} max={1440} className={`${input} w-28`} onBlur={e => { const minutes = Number(e.target.value); if (minutes >= 1 && minutes <= 1440) void updateIdentity(index, { ...r.identity!, runtimeMinutes: minutes }); }} /></label>}
      {["needs-capture-match", "already-captured"].includes(r.status) && <label className="flex gap-2 text-xs text-muted"><input type="checkbox" disabled={busy} checked={!!r.overrideCapture} onChange={e => setRows(prev => prev.map((x, i) => i === index ? { ...x, overrideCapture: e.target.checked } : x))} />I checked my captured watches on this date and this is a different watch.</label>}
      {!["already-captured", "already-imported", "queued"].includes(r.status) && <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" disabled={busy} checked={!!r.skip} onChange={e => setRows(prev => prev.map((x, i) => i === index ? { ...x, skip: e.target.checked } : x))} />Skip this record</label>}
    </td></tr>; })}</tbody></table></div><div className="flex items-center justify-between text-sm"><button type="button" disabled={!page} onClick={() => setPage(p => p - 1)}>Previous</button><span>Page {page + 1} of {Math.ceil(rows.length / 25)}</span><button type="button" disabled={(page + 1) * 25 >= rows.length} onClick={() => setPage(p => p + 1)}>Next</button></div>
    {matching !== null && rows[matching] && <MediaIdentityPicker key={matching} initialTitle={rows[matching].row.title} onChoose={identity => void updateIdentity(matching, identity)} onCancel={() => setMatching(null)} />}
    <button type="button" disabled={busy || !ready} className="min-h-11 rounded-[10px] bg-accent px-4 font-medium text-bg disabled:opacity-50" onClick={() => void importRows()}>Import {ready} viewing record{ready === 1 ? "" : "s"}</button><p className="text-xs text-muted">Unresolved rows remain here until matched. Confirmed show choices are reused when you preview again. Already imported or captured rows are skipped.</p></>}
  </section>;
}
