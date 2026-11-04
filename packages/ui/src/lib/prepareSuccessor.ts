/** Keep one successor ready without overlapping downloads. Retry transient
 * network/native failures, capped at one attempt per 30 seconds. The caller
 * cancels on source/owner changes; late results are released, never staged. */
export function prepareSuccessor(
  resolve: () => Promise<{ url: string; revoke?: () => void }>,
  stage: (url: string) => Promise<void>,
  onError: (error: unknown) => void,
): () => void {
  let cancelled = false;
  let attempts = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let release: (() => void) | undefined;
  async function attempt() {
    try {
      const resolved = await resolve();
      if (cancelled) {
        resolved.revoke?.();
        return;
      }
      release = resolved.revoke;
      await stage(resolved.url);
    } catch (error) {
      release?.();
      release = undefined;
      if (cancelled) return;
      onError(error);
      timer = setTimeout(
        () => void attempt(),
        Math.min(30_000, 2000 * 2 ** Math.min(attempts++, 4)),
      );
    }
  }
  void attempt();
  return () => {
    cancelled = true;
    clearTimeout(timer);
    release?.();
    release = undefined;
  };
}
