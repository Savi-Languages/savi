// A crash in one page must not take the app with it.
//
// React unmounts the ENTIRE tree when a render throws and nothing catches it,
// which presents to the user as the window going blank — no message, no
// navigation, nothing to click. That is how a single bad field killed the
// Words tab: `summary.gains` was absent from an older server's payload,
// `gains.find` threw during render, and the whole shell disappeared.
//
// The types cannot prevent this. `WordsSummary` describes the contract a
// server is SUPPOSED to honour; a long-running dev cloud, a stale deploy, or a
// half-rolled-out release honours whatever it was built with. Anything drawn
// from a network payload can throw, so the shell needs a floor under it.

import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Changing this resets the boundary — pass the route, so navigating away
   *  from a broken page clears the error instead of stranding the user on it.
   */
  resetKey?: unknown;
}

interface State {
  error: Error | null;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // The founder's report was "no notable log entries" — because a webview's
    // console isn't somewhere anyone is looking. Log loudly and identifiably.
    console.error("savi: page crashed —", error, info.componentStack);
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error !== null && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    const { error } = this.state;
    if (error === null) return this.props.children;

    return (
      <div className="mx-auto flex max-w-2xl flex-col gap-3 p-6">
        <h1 className="text-xl font-semibold tracking-tight">
          This page hit a problem
        </h1>
        <p className="text-[15px] text-muted">
          The rest of the app still works — switch tabs and come back. If it
          keeps happening, the most common cause is a backend older than this
          build: restart the local cloud so it matches.
        </p>
        <pre
          className={
            "overflow-x-auto rounded-card border border-border bg-surface " +
            "p-3 " +
            "text-xs text-muted"
          }
        >
          {error.message || String(error)}
        </pre>
        <button
          type="button"
          onClick={() => this.setState({ error: null })}
          className={
            "min-h-11 self-start rounded-[10px] border border-border px-4 " +
            "text-[15px] text-accent hover:bg-surface-2"
          }
        >
          Try again
        </button>
      </div>
    );
  }
}
