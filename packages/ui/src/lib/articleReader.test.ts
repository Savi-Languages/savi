import { afterEach, expect, it, vi } from "vitest";
import {
  articleReaderEnabled,
  articleSource,
  configureArticleReader,
  readArticle,
} from "./articleReader";

const en = "https://en.wikipedia.org/wiki/";
const ja = "https://ja.wikipedia.org/wiki/";
const article = en + "Paper_Moon";
const page = {
  ns: 0,
  pageid: 5,
  title: "Paper Moon",
  extract: "A synthetic page.\n<script>inert</script>",
};
const query = (...pages: unknown[]) => ({ query: { pages } });
const reply = (data: unknown) => Response.json(data);
const signal = () => new AbortController().signal;

afterEach(() => configureArticleReader());

it("keeps hosts without web opt-in offline", async () => {
  expect(articleReaderEnabled()).toBe(false);
  await expect(readArticle(article, signal())).rejects.toThrow();
});

it("requests one intro without credentials or redirects", async () => {
  const request = vi.fn<typeof fetch>(async () => reply(query(page)));
  configureArticleReader(request);
  expect(articleReaderEnabled()).toBe(true);
  expect(await readArticle(article, signal())).toBe(page.extract);
  expect(request).toHaveBeenCalledOnce();
  const [input, options] = request.mock.calls[0];
  const url = new URL(String(input));
  expect(url.origin + url.pathname).toBe("https://en.wikipedia.org/w/api.php");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    action: "query",
    titles: page.title,
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    exchars: "1200",
    format: "json",
    formatversion: "2",
    origin: "*",
  });
  expect(options).toMatchObject({
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
  });
  expect(options?.headers).toBeUndefined();
});

it("preserves Japanese titles in raw and encoded input", async () => {
  const url = ja + encodeURIComponent("紙の月");
  const source = articleSource(ja + "紙の月");
  expect(source).toEqual({ title: "紙の月", url, host: "ja.wikipedia.org" });
  expect(articleSource(url)).toEqual(source);
  configureArticleReader(async () =>
    reply(query({ ...page, title: "紙の月" })),
  );
  expect(await readArticle(url, signal())).toBe(page.extract);
});

it.each([
  "http://en.wikipedia.org/wiki/Private",
  "https://user@en.wikipedia.org/wiki/Private",
  "https://en.wikipedia.org:443/wiki/Private",
  "https://en.wikipedia.org.example.test/wiki/Private",
  "https://en.wikipedia.org/w/index.php?title=Private",
  "https://en.wikipedia.org/login/../wiki/Private",
  "https://en.wikipedia.org\\@example.test/wiki/Private",
  "https://example.test/wiki/Private",
  ...[
    "",
    ".",
    "..",
    "A/../Private",
    "Special:UserLogin",
    "User%3ASomeone",
    "A%252FB",
    "A%2fB",
    "A|B",
    "A%7cB",
    "A%0aB",
    "A%E2%80%AEB",
    "A?token=private",
    "A#",
    "A%3FB",
    "A%23B",
    "A%zz",
    "A".repeat(256),
  ].map((s) => en + s),
])("never contacts excluded page %s", async (url) => {
  const request = vi.fn<typeof fetch>();
  configureArticleReader(request);
  expect(articleSource(url)).toBeUndefined();
  await expect(readArticle(url, signal())).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it.each([
  () => new Response("login", { status: 403 }),
  () => new Response("<html>Login</html>"),
  () =>
    new Response("x".repeat(65537), {
      headers: { "Content-Type": "application/json" },
    }),
  () => reply({ error: "login" }),
  () => reply(query({ ...page, ns: 2 })),
  () => reply(query({ ...page, missing: true })),
  () => reply(query({ ...page, title: "Private" })),
  () => reply(query({ ...page, extract: "x".repeat(4097) })),
  () => reply(query({ ...page, extract: " " })),
  () => reply(query(page, page)),
  () => reply({ ...query(page), error: { code: "denied" } }),
])("rejects unsupported responses %#", async (response) => {
  configureArticleReader(async () => response());
  await expect(readArticle(article, signal())).rejects.toThrow();
});

it("ignores a delayed response after revocation", async () => {
  const cancel = new AbortController();
  const request = vi.fn<typeof fetch>(async (_, init) => {
    expect(init?.signal).toBe(cancel.signal);
    cancel.abort();
    return reply(query(page));
  });
  configureArticleReader(request);
  await expect(readArticle(article, cancel.signal)).rejects.toThrow();
  await expect(readArticle(article, cancel.signal)).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});
