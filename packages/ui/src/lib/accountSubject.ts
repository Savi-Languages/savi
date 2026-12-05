/**
 * Namespace only. The server validates the actual JWT; never use this as
 * authorization.
 */
export function optionalAccountSubject(
  token: string | null | undefined,
): string | null {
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
  return null;
}

export function accountSubject(token: string | null | undefined): string {
  const subject = optionalAccountSubject(token);
  if (!subject) throw new Error("Sign in to save target words.");
  return subject;
}
