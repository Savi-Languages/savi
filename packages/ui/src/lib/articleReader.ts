// The web host opts in. Native shells never acquire a network bridge here.
let request: typeof fetch | undefined;
export function configureArticleReader(reader?: typeof fetch) {
  request = reader;
}
export function articleReaderEnabled() {
  return !!request;
}

export function articleSource(input: string) {
  // Check the original spelling first. URL would silently resolve dot paths,
  // strip control characters, and drop explicit default ports.
  const match = /^https:\/\/((?:en|ja)\.wikipedia\.org)\/wiki\/([^/?#]+)$/.exec(
    input,
  );
  if (!match || input.length > 820) return;
  const host = match[1];
  let slug: string;
  try {
    slug = decodeURIComponent(match[2]);
  } catch {
    return;
  }
  if (
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_().-]*$/u.test(slug) ||
    slug.endsWith("_") ||
    slug.includes("__") ||
    new TextEncoder().encode(slug).length > 255
  )
    return;
  return {
    host,
    title: slug.replaceAll("_", " "),
    url: "https://" + host + "/wiki/" + encodeURIComponent(slug),
  };
}

const limit = 64 * 1024;
export function validExcerpt(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 4096 &&
    !!value.trim() &&
    !value.includes("\0")
  );
}

async function parseIntro(response: Response, signal: AbortSignal) {
  const type = response.headers.get("Content-Type")?.split(";")[0];
  if (
    !response.ok ||
    response.redirected ||
    !response.body ||
    type?.trim().toLowerCase() !== "application/json" ||
    Number(response.headers.get("Content-Length")) > limit
  ) {
    await response.body?.cancel();
    throw Error("Article unavailable.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let result = "";
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw Error("Article too large.");
      result += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(result + decoder.decode());
  } finally {
    await reader.cancel();
  }
}

export async function readArticle(input: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const source = articleSource(input);
  if (!request || !source) throw Error("Unsupported page.");
  const url = new URL("https://" + source.host + "/w/api.php");
  url.search = new URLSearchParams({
    action: "query",
    titles: source.title,
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    exchars: "1200",
    format: "json",
    formatversion: "2",
    origin: "*",
  }).toString();
  const response = await request(url.href, {
    method: "GET",
    credentials: "omit",
    redirect: "error",
    referrerPolicy: "no-referrer",
    cache: "no-store",
    signal,
  });
  signal.throwIfAborted();
  const data = await parseIntro(response, signal);
  signal.throwIfAborted();
  const pages = data?.query?.pages;
  const page = Array.isArray(pages) && pages.length === 1 ? pages[0] : null;
  const extract: unknown = page?.extract;
  if (
    data?.error ||
    !page ||
    page.ns !== 0 ||
    page.missing ||
    page.invalid ||
    !Number.isSafeInteger(page.pageid) ||
    page.pageid <= 0 ||
    page.title !== source.title ||
    !validExcerpt(extract)
  ) {
    throw Error("Article unavailable.");
  }
  return extract;
}
