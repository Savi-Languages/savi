import { ApiClient, type KeyValueStore } from "./api";

class MemoryStorage implements KeyValueStore {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

function stubFetch(
  handler: (
    url: string,
    init?: RequestInit,
  ) => { status?: number; json?: unknown } = () => ({}),
) {
  const calls: RecordedCall[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const out = handler(url, init);
    return new Response(JSON.stringify(out.json ?? {}), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fn, calls };
}

function makeClient(handler?: Parameters<typeof stubFetch>[0]) {
  const storage = new MemoryStorage();
  const { fn, calls } = stubFetch(handler);
  const client = new ApiClient({
    fetchFn: fn,
    storage,
    defaultOrigin: "http://default.local",
  });
  return { client, storage, calls };
}

function headerOf(call: RecordedCall, name: string): string | undefined {
  return (call.init?.headers as Record<string, string> | undefined)?.[name];
}

export { makeClient, headerOf, MemoryStorage };
