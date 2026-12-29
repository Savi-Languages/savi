import type { MintedToken } from "./drive";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** A fetch double: a queue of responder functions, plus a call ledger. */
function scriptedFetch(responders: Array<(call: Call) => Response>) {
  const calls: Call[] = [];
  let i = 0;
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    calls.push(call);
    const responder = responders[Math.min(i, responders.length - 1)];
    i += 1;
    return responder(call);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function jsonRes(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

const freshToken = (): MintedToken => ({
  accessToken: "tok-1",
  expiresAtMs: Date.now() + 3600_000,
});

export { scriptedFetch, jsonRes, freshToken };
