import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TodayStats } from "@savi/shared";

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-3xl font-semibold text-slate-900">{value}</p>
    </div>
  );
}

// Mirrors the desktop shell's RecordedSnippet (serde camelCase).
type RecordedSnippetPayload = {
  sampleRateHz: number;
  samplesB64: string;
};

type Snippet = {
  samples: Float32Array;
  sampleRateHz: number;
  seconds: number;
  peak: number;
};

function decodeSnippet(payload: RecordedSnippetPayload): Snippet {
  const raw = atob(payload.samplesB64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const samples = new Float32Array(bytes.buffer);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  return {
    samples,
    sampleRateHz: payload.sampleRateHz,
    seconds: samples.length / payload.sampleRateHz,
    peak,
  };
}

const RECORD_SECONDS = 5;

/** Dev-only loop test for the macOS capture adapter: record a snippet of
 * system audio (held in memory, never saved) and play it back. */
function CaptureTest() {
  const [phase, setPhase] = useState<"idle" | "recording" | "playing">("idle");
  const [snippet, setSnippet] = useState<Snippet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // Tear down any live AudioContext when the panel unmounts.
  useEffect(() => () => void audioCtxRef.current?.close(), []);

  const record = async () => {
    setError(null);
    setSnippet(null);
    setPhase("recording");
    try {
      const payload = await invoke<RecordedSnippetPayload>("record_system_audio", {
        seconds: RECORD_SECONDS,
      });
      setSnippet(decodeSnippet(payload));
    } catch (e) {
      setError(String(e));
    } finally {
      setPhase("idle");
    }
  };

  const play = async () => {
    if (!snippet) return;
    const ctx = new AudioContext({ sampleRate: snippet.sampleRateHz });
    audioCtxRef.current = ctx;
    const buffer = ctx.createBuffer(1, snippet.samples.length, snippet.sampleRateHz);
    buffer.copyToChannel(snippet.samples, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    setPhase("playing");
    source.onended = () => {
      setPhase("idle");
      void ctx.close();
      audioCtxRef.current = null;
    };
    source.start();
  };

  return (
    <div className="mt-6 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-sm font-semibold text-slate-900">Capture test</h2>
      <p className="mt-1 text-sm text-slate-500">
        Records {RECORD_SECONDS}s of system audio into memory (never saved) and plays
        it back. Play something first — first use asks for the system-audio
        recording permission.
      </p>
      <div className="mt-4 flex items-center gap-3">
        <button
          onClick={record}
          disabled={phase !== "idle"}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {phase === "recording" ? `Recording ${RECORD_SECONDS}s…` : `Record ${RECORD_SECONDS}s`}
        </button>
        <button
          onClick={play}
          disabled={phase !== "idle" || !snippet}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-900 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {phase === "playing" ? "Playing…" : "Play back"}
        </button>
        {snippet && (
          <span className="text-sm text-slate-500">
            {snippet.seconds.toFixed(2)}s @ {snippet.sampleRateHz} Hz · peak{" "}
            {snippet.peak.toFixed(3)}
            {snippet.peak === 0 && " — silence captured, was audio playing?"}
          </span>
        )}
      </div>
      {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
    </div>
  );
}

export default function App() {
  const [stats, setStats] = useState<TodayStats | null>(null);

  useEffect(() => {
    invoke<TodayStats>("get_today_stats").then(setStats);
  }, []);

  return (
    <main className="min-h-screen bg-slate-50 p-8">
      <h1 className="text-xl font-semibold text-slate-900">Today</h1>
      <p className="mt-1 text-sm text-slate-500">
        Placeholder data — the capture pipeline isn't wired up yet.
      </p>
      {stats && (
        <div className="mt-6 grid grid-cols-3 gap-4">
          <StatCard label="Events captured" value={String(stats.eventsCaptured)} />
          <StatCard label="Minutes listened" value={String(stats.minutesListened)} />
          <StatCard label="Top app" value={stats.topApp ?? "—"} />
        </div>
      )}
      <CaptureTest />
    </main>
  );
}
