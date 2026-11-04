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
