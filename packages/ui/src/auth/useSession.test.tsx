// @vitest-environment jsdom
import { renderHook, waitFor, act } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useSession } from "./useSession";

test("a returned session restore error offers retry and recovers", async () => {
  const getSession = vi
    .fn()
    .mockResolvedValueOnce({
      data: { session: null },
      error: new Error("Secure storage unavailable"),
    })
    .mockResolvedValueOnce({
      data: { session: { user: { id: "owner" } } },
      error: null,
    });
  const client = {
    auth: {
      getSession,
      onAuthStateChange: () => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  } as unknown as SupabaseClient;
  const { result } = renderHook(() => useSession(client));
  await waitFor(() =>
    expect(result.current.error).toMatch(/could not be restored/),
  );
  expect(result.current.ready).toBe(true);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.session?.user.id).toBe("owner"));
  expect(result.current.error).toBeNull();
});

test.each([true, false])(
  "a newer sign-in supersedes a late restore (failure %s)",
  async (failure) => {
    let complete!: () => void;
    let authChange!: (name: string, session: unknown) => void;
    const auth = {
      getSession: () =>
        new Promise((resolve, reject) => {
          complete = () => {
            if (failure) reject(Error("stale"));
            else resolve({ data: { session: { user: { id: "old" } } } });
          };
        }),
      onAuthStateChange: (cb: typeof authChange) => {
        authChange = cb;
        return { data: { subscription: { unsubscribe: vi.fn() } } };
      },
    };
    const client = { auth } as unknown as SupabaseClient;
    const view = renderHook(() => useSession(client));
    act(() => authChange("SIGNED_IN", { user: { id: "new" } }));
    await act(async () => complete());
    expect(view.result.current.session?.user.id).toBe("new");
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.ready).toBe(true);
    view.unmount();
  },
);
