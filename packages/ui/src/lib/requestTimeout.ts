/**
 * Abort where supported and settle even if a native HTTP bridge ignores abort.
 */
export class RequestTimeoutError extends Error {
  constructor() {
    super("Request timed out");
  }
}
export async function withRequestTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms = 15000,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RequestTimeoutError());
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timer!);
  }
}
