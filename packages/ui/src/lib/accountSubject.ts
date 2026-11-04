/**
 * Namespace only. The server validates the actual JWT; never use this as
 * authorization.
 */
export function accountSubject(token: string | null | undefined): string {
  if (token?.startsWith("dev:") && token.length > 4) return token.slice(4);
  try {
    const segment = (token ?? "")
      .split(".")[1]
      .replace(/-/g, "+")
      .replace(/_/g, "/");
    const { sub } = JSON.parse(atob(segment));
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
