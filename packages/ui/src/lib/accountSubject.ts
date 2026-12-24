function claims(token?: string | null): { sub?: unknown; exp?: unknown } {
  const segment = (token ?? "")
    .split(".")[1]
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return JSON.parse(atob(segment));
}

// Queue routing only. The daemon verifies the actual session.
export function hasLiveSession(token: string): boolean {
  if (token.startsWith("dev:")) return token.length > 4;
  try {
    const { exp } = claims(token);
    return (
      typeof exp === "number" && Number.isFinite(exp) && exp > Date.now() / 1000
    );
  } catch {
    return false;
  }
}

/**
 * Namespace only. The server validates the actual JWT; never use this as
 * authorization.
 */
export function accountSubject(token: string | null | undefined): string {
  if (token?.startsWith("dev:") && token.length > 4) return token.slice(4);
  try {
    const { sub } = claims(token);
    if (typeof sub === "string" && sub) return sub;
  } catch {
    /* invalid / signed out */
  }
  throw new Error("Sign in to save target words.");
}

/** Cache namespace only; opaque daemon credentials remain isolated too. */
export function accountScope(token: string | null | undefined): string {
  try {
    return "user:" + accountSubject(token);
  } catch {
    return "credential:" + (token ?? "");
  }
}
