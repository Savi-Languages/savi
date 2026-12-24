// The Drive token handshake between the page and the service worker's
// /drive-audio proxy.
//
// WHY PULL, NOT JUST PUSH: the page used to push the token once
// (`DRIVE_TOKEN`) and the worker kept it in a module variable. But a service
// worker is killed whenever the browser likes — Chrome on Android does it after
// ~30 s idle and under memory pressure — and its module state dies with it. The
// next `<audio>` request (a resume after a long pause, or an episode opened at
// an unlucky moment) then reached a fresh, tokenless worker, got a 401, and
// Chrome reported that as `MEDIA_ELEMENT_ERROR: Format error`. Nothing ever
// re-primed, so the element stayed broken until a remount.
//
// So the worker now ASKS for a token whenever it has none (or Drive rejects
// the one it has), over a MessageChannel to a controlled window. The push
// remains as the fast path; the pull is what makes worker death survivable.
// The token is still memory-only on both sides — never cached, never in a URL.

export const DRIVE_TOKEN = "DRIVE_TOKEN";
export const DRIVE_TOKEN_REQUEST = "DRIVE_TOKEN_REQUEST";

/** How long the worker waits for a page to answer. A frozen background page
 *  never will; the request then fails like a missing token always did. */
export const TOKEN_REQUEST_TIMEOUT_MS = 8_000;

/** The slice of a window client the worker needs. */
export interface TokenClient {
  /** The browser's stable client id. `clients.get()` and `matchAll()` hand
   *  back a NEW wrapper object for the same page on every call, so identity
   *  is this id, never the object. */
  readonly id?: string;
  postMessage(message: unknown, transfer: Transferable[]): void;
}

/** The slice of `self.clients` the worker needs. */
export interface TokenClients {
  get(id: string): Promise<TokenClient | undefined | null>;
  matchAll(options: { type: "window" }): Promise<readonly TokenClient[]>;
}

/**
 * Ask a page for a Drive token. Prefers the client that made the request; a
 * media fetch normally carries its document's id, but fall back to any window
 * when it doesn't. `force` asks the page to discard its cached token and mint a
 * new one — used when Drive just rejected the old one.
 *
 * Resolves `null` when no page answers in time; never rejects.
 */
export async function requestDriveToken(
  clients: TokenClients,
  clientId: string | null | undefined,
  force: boolean,
  timeoutMs: number = TOKEN_REQUEST_TIMEOUT_MS,
): Promise<string | null> {
  const candidates: TokenClient[] = [];
  if (clientId) {
    const own = await clients.get(clientId).catch(() => undefined);
    if (own) candidates.push(own);
  }
  for (const c of await clients.matchAll({ type: "window" }).catch(() => [])) {
    // Dedupe by id: object identity would list the requesting page twice
    // (two wrappers), halving its share of the timeout and, with `force`,
    // minting twice.
    const dup = candidates.some(
      (k) => k === c || (k.id !== undefined && k.id === c.id),
    );
    if (!dup) candidates.push(c);
  }
  // Ask one at a time: a frozen background tab must not starve the visible
  // one, but asking every tab at once would mint a token per tab.
  const perClient = Math.max(
    1,
    Math.floor(timeoutMs / Math.max(1, candidates.length)),
  );
  for (const client of candidates) {
    const token = await askOne(client, force, perClient);
    if (token) return token;
  }
  return null;
}

function askOne(
  client: TokenClient,
  force: boolean,
  timeoutMs: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, timeoutMs);
    channel.port1.onmessage = (e: MessageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      const token = (e.data as { token?: unknown } | null)?.token;
      resolve(typeof token === "string" && token.length > 0 ? token : null);
    };
    try {
      client.postMessage({ type: DRIVE_TOKEN_REQUEST, force }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/** The slice of `navigator.serviceWorker` the page side needs. */
export interface TokenContainer {
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
}

/**
 * Page side: answer the worker's token requests. `mint(force)` returns a valid
 * token (re-minting when `force`). Answers with `{ token: null }` on failure so
 * the worker stops waiting rather than timing out.
 */
export function answerDriveTokenRequests(
  container: TokenContainer,
  mint: (force: boolean) => Promise<string>,
): void {
  container.addEventListener("message", (e: MessageEvent) => {
    const data = e.data as { type?: unknown; force?: unknown } | null;
    if (data?.type !== DRIVE_TOKEN_REQUEST) return;
    const port = e.ports[0];
    if (!port) return;
    mint(data.force === true).then(
      (token) => port.postMessage({ token }),
      () => port.postMessage({ token: null }),
    );
  });
}
