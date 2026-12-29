// Resolve a start while the workspace registry lock is held. A task name
// describes the work, not the chat. Anonymous shells may be unrelated.
export function sessionId(env = process.env) {
  return env.CODEX_THREAD_ID || env.CLAUDE_CODE_SESSION_ID;
}

export function reservation(items, request, space, env = process.env) {
  const { parallel, reason, task } = request;
  const session = sessionId(env);
  const active = items.filter(
    (item) => session && item.session === session && !item.finished,
  );
  const reasons = ["writer", "compare", "conflict"];
  if (reason && (!parallel || !reasons.includes(reason))) {
    throw Error("Use --parallel --reason writer|compare|conflict");
  }
  const allocate = () => {
    if (env.SAVI_LEASE_ID) {
      throw Error("Unset SAVI_LEASE_ID before starting a new reservation.");
    }
  };
  if (!active.length) return allocate();

  const label = active.map(({ task, id }) => task + " (" + id + ")").join(", ");
  const named = active.filter((item) => item.task === task);
  // A retry of an explicitly isolated task must not create yet another copy.
  if (parallel && !named.length) {
    if (!reason) {
      throw Error(
        "Already reserved " +
          label +
          ". Reuse it or add --reason writer|compare|conflict.",
      );
    }
    if (space.low) {
      throw Error(
        "Low disk space. Finish or reuse " +
          label +
          " before starting another worktree.",
      );
    }
    return allocate();
  }
  if (env.SAVI_LEASE_ID) {
    const asserted = active.find((item) => item.id === env.SAVI_LEASE_ID);
    if (asserted && (!named.length || named.includes(asserted))) {
      return asserted;
    }
    throw Error("SAVI_LEASE_ID does not match the workspace: " + label);
  }
  if (named.length === 1) return named[0];
  if (active.length === 1) return active[0];
  throw Error("Select an existing task or set SAVI_LEASE_ID: " + label);
}
