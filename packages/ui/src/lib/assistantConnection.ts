import type { ApprovedQuery } from "./assistantReads";

const endpoint = "http://127.0.0.1:31791/query";
const encoder = new TextEncoder();
export function hex(bytes: Uint8Array) {
  return Array.from(bytes, (n) => n.toString(16).padStart(2, "0")).join("");
}

function bytes(text: string) {
  if (!/^[0-9a-f]{64}$/.test(text)) throw Error("Invalid connection code");
  return Uint8Array.from(text.match(/../g)!, (s) => parseInt(s, 16));
}

export async function pairedConnection(pair: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(pair),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
  return async (
    signal: AbortSignal,
    check: () => void,
    previous?: { id: string; answer?: unknown },
  ) => {
    const nonce = crypto.randomUUID();
    const body = JSON.stringify({ ...previous, nonce, at: Date.now() });
    const tag = await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode("app:" + body),
    );
    check();
    const response = await fetch(endpoint, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal,
      headers: {
        "Content-Type": "application/json",
        "X-Soak": hex(new Uint8Array(tag)),
      },
      body,
    });
    if (!response.ok) throw Error("Adapter unavailable");
    const text = await response.text();
    const signed = await crypto.subtle.verify(
      "HMAC",
      key,
      bytes(response.headers.get("X-Soak") ?? ""),
      encoder.encode("adapter:" + text),
    );
    if (!signed) throw Error("Unpaired adapter");
    check();
    const message = JSON.parse(text);
    if (message.nonce !== nonce) throw Error("Expired request");
    return message as { request?: ApprovedQuery; highlight?: string };
  };
}
