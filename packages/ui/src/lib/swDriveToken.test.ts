import { describe, expect, it, vi } from "vitest";
import {
  answerDriveTokenRequests,
  DRIVE_TOKEN_REQUEST,
  requestDriveToken,
  type TokenClient,
  type TokenClients,
} from "./swDriveToken";

/** A window client wired to a real page-side responder via the same
 *  MessageChannel transfer the browser would perform. */
function pageClient(
  mint: (force: boolean) => Promise<string>,
): TokenClient & { asked: unknown[] } {
  const listeners: ((e: MessageEvent) => void)[] = [];
  answerDriveTokenRequests(
    { addEventListener: (_t, l) => listeners.push(l) },
    mint,
  );
  const asked: unknown[] = [];
  return {
    asked,
    postMessage(message, transfer) {
      asked.push(message);
      const ports = transfer as MessagePort[];
      for (const l of listeners)
        l(new MessageEvent("message", { data: message, ports }));
    },
  };
}

/** A frozen background page: takes the message, never answers. */
const frozenClient = (): TokenClient => ({ postMessage: () => {} });

function clientsOf(
  byId: Record<string, TokenClient>,
  windows: TokenClient[],
): TokenClients {
  return {
    get: async (id) => byId[id],
    matchAll: async () => windows,
  };
}

describe(
  "drive token pull (a restarted " + "service worker recovers its token)",
  () => {
    it("gets a token from the page that made the request", async () => {
      const page = pageClient(async () => "fresh");
      const token = await requestDriveToken(
        clientsOf({ c1: page }, [page]),
        "c1",
        false,
      );
      expect(token).toBe("fresh");
      expect(page.asked).toEqual([{ type: DRIVE_TOKEN_REQUEST, force: false }]);
    });

    it(
      "passes `force` through so the page " +
        "re-mints after Drive rejected a token",
      async () => {
        const mint = vi.fn(async (force: boolean) =>
          force ? "reminted" : "cached",
        );
        const page = pageClient(mint);
        expect(await requestDriveToken(clientsOf({}, [page]), "", true)).toBe(
          "reminted",
        );
        expect(mint).toHaveBeenCalledWith(true);
      },
    );

    it(
      "falls back to any window when " + "the requesting client is unknown",
      async () => {
        const page = pageClient(async () => "any");
        expect(
          await requestDriveToken(clientsOf({}, [page]), "gone", false),
        ).toBe("any");
      },
    );

    it("skips a frozen page and asks the next one", async () => {
      const page = pageClient(async () => "awake");
      const token = await requestDriveToken(
        clientsOf({}, [frozenClient(), page]),
        null,
        false,
        40,
      );
      expect(token).toBe("awake");
    });

    it(
      "resolves null — never hangs, " + "never throws — when nobody answers",
      async () => {
        expect(
          await requestDriveToken(
            clientsOf({}, [frozenClient()]),
            null,
            false,
            20,
          ),
        ).toBeNull();
        expect(
          await requestDriveToken(clientsOf({}, []), null, false, 20),
        ).toBeNull();
      },
    );

    it(
      "answers a failed mint with null " +
        "instead of leaving the worker waiting",
      async () => {
        const page = pageClient(async () => {
          throw new Error("signed out");
        });
        expect(
          await requestDriveToken(clientsOf({}, [page]), null, false, 5_000),
        ).toBeNull();
      },
    );

    it("the page ignores unrelated messages", async () => {
      const mint = vi.fn(async () => "x");
      const listeners: ((e: MessageEvent) => void)[] = [];
      answerDriveTokenRequests(
        { addEventListener: (_t, l) => listeners.push(l) },
        mint,
      );
      listeners[0](
        new MessageEvent("message", { data: { type: "SOMETHING_ELSE" } }),
      );
      expect(mint).not.toHaveBeenCalled();
    });

    it(
      "asks a page once even when the browser " +
        "hands back a fresh wrapper per lookup",
      async () => {
        // Real WindowClients: get() and matchAll() return different objects
        // for the same page. Deduping by identity listed it twice, halving its
        // share of the budget — so a mint slower than half the budget timed
        // out and the page was asked (and minted) again.
        let finishMint!: (token: string) => void;
        const token = new Promise<string>((resolve) => {
          finishMint = resolve;
        });
        const mint = vi.fn(() => token);
        const listeners: ((e: MessageEvent) => void)[] = [];
        answerDriveTokenRequests(
          { addEventListener: (_t, l) => listeners.push(l) },
          mint,
        );
        const wrapper = (): TokenClient => ({
          id: "page-1",
          postMessage(message, transfer) {
            for (const l of listeners)
              l(
                new MessageEvent("message", {
                  data: message,
                  ports: transfer as MessagePort[],
                }),
              );
          },
        });
        const clients: TokenClients = {
          get: async () => wrapper(),
          matchAll: async () => [wrapper()],
        };
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const result = requestDriveToken(clients, "page-1", true, 200);
          await vi.advanceTimersByTimeAsync(0);
          expect(mint).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(120);
          finishMint("once");
          expect(await result).toBe("once");
          expect(mint).toHaveBeenCalledTimes(1);
        } finally {
          vi.useRealTimers();
        }
      },
    );
  },
);
