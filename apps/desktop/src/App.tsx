import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { TodayStats } from "@flow/shared";

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <p className="text-sm text-slate-500">{label}</p>
      <p className="mt-1 text-3xl font-semibold text-slate-900">{value}</p>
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
    </main>
  );
}
