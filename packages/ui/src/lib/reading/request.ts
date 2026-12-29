import { RequestTimeoutError, withRequestTimeout } from "../requestTimeout";
import { api } from "../instances";
import { ApiError } from "../api";
import { readingAccountScope, ReadingServiceMissing } from "./progress";

export async function readingRequest<T>(
  path: string,
  method: string,
  body: unknown,
  scope: string,
): Promise<T> {
  if (readingAccountScope() !== scope)
    throw new ApiError(401, "Account changed. Reopen your reading library.");
  try {
    return await withRequestTimeout(async (signal) => {
      let response: Response;
      try {
        response = await api.fetchRaw(`${api.baseUrl}/v2/reading${path}`, {
          method,
          signal,
          // The repository reconciles offline records against a versioned
          // index. A cached HTTP 200 would masquerade as fresh cloud progress.
          cache: "no-store",
          headers: {
            authorization: `Bearer ${api.token}`,
            "content-type": "application/json",
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        throw new ApiError(
          0,
          "Reading sync unavailable. Changes are saved on this device.",
        );
      }
      if (readingAccountScope() !== scope)
        throw new ApiError(
          401,
          "Account changed. Reopen your reading library.",
        );
      // A bridge may return a saved response despite the no-store request.
      // Only live replies can authorize uploads or acknowledge a write.
      if (response.headers.get("x-savi-offline") === "1")
        throw new ApiError(0, "Reading is waiting for a live connection.");
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        if (readingAccountScope() !== scope)
          throw new ApiError(
            401,
            "Account changed. Reopen your reading library.",
          );
        if (response.status === 404 || response.status === 405) {
          if (path === "")
            throw new ReadingServiceMissing(
              response.status,
              "This server does not provide Reading sync.",
            );
          // A deployed Reading API returns a JSON error for a missing book.
          // A blank router 404 can also mean that the whole API is absent.
          if (!detail?.error) await readingRequest("", "GET", undefined, scope);
        }
        throw new ApiError(
          response.status,
          detail?.error ?? "Could not sync reading.",
        );
      }
      try {
        const result = await response.json();
        if (readingAccountScope() !== scope)
          throw new ApiError(
            401,
            "Account changed. Reopen your reading library.",
          );
        return result;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          0,
          "Reading service returned an unreadable response. Showing local " +
            "data.",
        );
      }
    });
  } catch (error) {
    if (error instanceof RequestTimeoutError)
      throw new ApiError(
        0,
        "Reading sync timed out. Changes are saved on this device.",
      );
    throw error;
  }
}
