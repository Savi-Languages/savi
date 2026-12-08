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

/** Cache namespace only; opaque daemon credentials remain isolated too. */
export function accountScope(token: string | null | undefined): string {
  try {
    return "user:" + accountSubject(token);
  } catch {
    return "credential:" + (token ?? "");
  }
}

/** Capture the account that owns a multi-step request, including its server. */
export function guardAccount(client: {
  baseUrl: string;
  token: string | null;
}): () => void {
  const server = client.baseUrl;
  const owner = accountScope(client.token);
  return () => {
    if (client.baseUrl !== server || accountScope(client.token) !== owner)
      throw Error("Account changed. Reopen the episode.");
  };
}
