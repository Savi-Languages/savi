// TypeScript mirrors of flow-core's serde output (camelCase via serde rename).
// Keep in lockstep with crates/flow-core/src/{event,stats}.rs.

export interface LearningEvent {
  id: string;
  kind: "heard";
  sourceApp: string | null;
  lang: string | null;
  text: string;
  heardAtMs: number;
  createdAtMs: number;
}

export interface TodayStats {
  eventsCaptured: number;
  minutesListened: number;
  topApp: string | null;
}
