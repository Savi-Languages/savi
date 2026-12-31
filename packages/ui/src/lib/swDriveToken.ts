// The Drive token handshake between the page and the service worker's
// /drive-audio proxy.
//
// Keep credentials in the requesting document. A restarted worker asks
// that page on demand and never borrows the login from a different tab.

export const DRIVE_AUDIO_SCOPE = "DRIVE_AUDIO_SCOPE";
export function supportsScopedDriveAudio(
  worker: TokenClient,
): Promise<boolean> {
  return supportsWorkerCapability(worker, DRIVE_AUDIO_SCOPE);
}
export function supportsWorkerCapability(
  worker: TokenClient,
  capability: string,
): Promise<boolean> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (supported: boolean) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(supported);
    };
    const timer = setTimeout(() => finish(false), 1_000);
    channel.port1.onmessage = (event) =>
      finish(event.data === capability);
    try {
      worker.postMessage({ type: capability }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish(false);
    }
  });
}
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

/** Only the requesting document may supply a bearer. If the page is
 *  gone, another open tab may belong to a different account. */
export async function requestDriveToken(
  clients: TokenClients,
  clientId: string | null | undefined,
  force: boolean,
  timeoutMs: number = TOKEN_REQUEST_TIMEOUT_MS,
): Promise<string | null> {
  if (!clientId) return null;
  const page = await clients.get(clientId).catch(() => undefined);
  return page ? askOne(page, force, timeoutMs) : null;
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
