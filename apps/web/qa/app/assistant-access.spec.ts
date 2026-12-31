import { expect, test, type Page } from "@playwright/test";
import { once } from "node:events";
import { appLink } from "../../../../scripts/savi-mcp-link.mjs";
import { server } from "../../../../scripts/savi-mcp.mjs";

async function connect(
  page: Page,
  baseURL: string | undefined,
  history = false,
) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.name));
  // Emulate the desktop WebView against a new loopback fixture. Do not
  // contact an installed assistant or use a personal client configuration.
  let origin = "";
  const outsideQA = new RegExp(
    "^https?://(?!127\\.0\\.0\\.1:" + new URL(baseURL!).port + "/)",
  );
  await page.route(outsideQA, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (url.port !== "31791") return route.abort();
    if (!origin || url.pathname !== "/query") return route.abort();
    const headers = {
      "access-control-allow-origin": new URL(page.url()).origin,
      "access-control-allow-headers": "Content-Type,X-Soak",
      "access-control-allow-methods": "POST",
      "access-control-expose-headers": "X-Soak",
    };
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    const response = await fetch(origin + "/query", {
      method: "POST",
      body: req.postData(),
      headers: {
        "content-type": "application/json",
        origin: "http://tauri.localhost",
        "x-soak": req.headers()["x-soak"],
      },
    });
    await route.fulfill({
      status: response.status,
      headers: {
        ...headers,
        "content-type": "application/json",
        "x-soak": response.headers.get("x-soak") ?? "",
      },
      body: await response.text(),
    });
  });
  const url = "/qa/reading.html?shows&library&repeatCue&assistantPilot";
  await page.goto(history ? url + "&plan" : url, {
    waitUntil: "domcontentloaded",
    timeout: 110000,
  });
  expect(errors).toEqual([]);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page
    .getByRole("checkbox", { name: /Transcript excerpts/ })
    .check({ timeout: 60000 });
  if (history)
    await page.getByRole("checkbox", { name: /Recent activities/ }).check();
  await button("Create connection code").click();
  const link = appLink(
    await page.getByLabel("Connection code").inputValue(),
    0,
  );
  try {
    await once(link.server, "listening");
    origin = "http://127.0.0.1:" + link.server.address().port;
    const dispatch = server(link.read);
    let seq = 0;
    const send = (method: string, params = {}) =>
      dispatch({ jsonrpc: "2.0", method, params, id: ++seq });
    await send("initialize", { protocolVersion: "2025-06-18" });
    await button("Connect").click();
    await expect(page.getByRole("status")).toContainText("Connected");
    return { link, errors, button, send, origin };
  } catch (error) {
    link.close();
    throw error;
  }
}

test("coaching uses only approved history and excerpts", async ({
  page,
  baseURL,
}) => {
  const { link, errors, button, send } = await connect(page, baseURL, true);
  try {
    const query = "同じ言葉";
    const plan = async (goal: string, minutes: number, excludeTitle = "") => {
      const response = await send("tools/call", {
        name: "practice_plan",
        arguments: { query, minutes, goal, excludeTitle },
      });
      expect(response.result.isError).toBe(false);
      const result = JSON.parse(response.result.content[0].text);
      const durations = result.activities.map(
        (a: { seconds: number }) => a.seconds,
      );
      expect(durations).toEqual(
        minutes === 5 ? [60, 150, 90] : [180, 450, 270],
      );
      return result;
    };
    const history = async () => {
      const reply = await send("tools/call", {
        name: "word_history",
        arguments: { query },
      });
      return JSON.parse(reply.result.content[0].text);
    };
    const before = await history();
    expect(before.rows).toHaveLength(2);
    const listening = await plan("listening", 5);
    expect(listening.evidence).toEqual({
      rating: 1,
      occurredAtMs: before.rows[1].occurredAtMs,
    });
    expect(listening.example).toMatchObject({
      quote: "同じ言葉をもう一度。",
      hasAudioTiming: true,
    });
    expect(listening.reason).not.toMatch(/repeat|failed to hear/i);
    expect(listening.example.replay).toContain("/moment/");
    expect(listening.activities[0].replay).toBe(listening.example.replay);
    expect(listening.previousEvidence).toBeUndefined();
    const reading = await plan("reading", 15);
    expect(reading.example.quote).toBe(listening.example.quote);
    expect(reading.activities[0].replay).toBe(reading.example.replay);
    expect(reading.activities[0].task).not.toBe(listening.activities[0].task);
    const changed = await plan("reading", 5, reading.example.title);
    expect(changed.example?.title).not.toBe(reading.example.title);
    expect(changed.activities[0].replay).toBe(changed.example?.replay);
    expect(changed.example || changed.suggestion).toBeTruthy();
    expect(await history()).toEqual(before);
    const summary = await send("tools/call", {
      name: "review_summary",
      arguments: { query },
    });
    expect(summary.result.isError).toBe(true);
    await expect(button("Open cited moment")).toHaveCount(0);
    await expect(page.locator(".reading-reader")).toHaveCount(0);
    await button("Revoke access").click();
    await expect(page.getByRole("status")).toHaveText("Access off.");
    await expect(page.getByRole("checkbox", { checked: true })).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    link.close();
  }
});

async function confirmMoment(
  page: Page,
  origin: string,
  link: string,
  quote: string,
) {
  const replay = new URL(link);
  expect(replay.origin).toBe("http://127.0.0.1:31791");
  expect(replay.pathname).not.toContain("同じ");
  const open = page.getByRole("button", { name: "Open cited moment" });
  await expect(open).toHaveCount(0);
  const confirmation = await page.context().newPage();
  await confirmation.goto(origin + replay.pathname);
  await expect(confirmation.locator("body")).not.toContainText(quote);
  await confirmation
    .getByRole("button", { name: "Show this moment in Soak" })
    .click();
  await expect(confirmation.locator("body")).toContainText("Return to");
  await confirmation.close();
  await expect(page.locator(".reading-reader")).toHaveCount(0);
  await open.press("Enter");
}

test("a fifteen-minute listening plan opens its first activity", async ({
  page,
  baseURL,
}) => {
  const { link, errors, send, origin } = await connect(page, baseURL, true);
  try {
    const result = await send("tools/call", {
      name: "practice_plan",
      arguments: { query: "同じ言葉", minutes: 15, goal: "listening" },
    });
    expect(result.result.isError).toBe(false);
    const { example, activities } = JSON.parse(result.result.content[0].text);
    expect(example.startMs).toBe(10000);
    expect(activities[0].replay).toBe(example.replay);
    await confirmMoment(page, origin, activities[0].replay, example.quote);
    await expect(page.locator(".reading-reader")).toHaveAttribute(
      "data-mode",
      "listen",
      { timeout: 20000 },
    );
    await expect(page.locator(".reader-timeline input")).toHaveValue("0");
    await expect(page.locator(".coast-listen-copy")).toContainText(
      example.quote,
    );
    expect(errors).toEqual([]);
  } finally {
    link.close();
  }
});

test("assistant citation opens the correct repeated recording", async ({
  page,
  baseURL,
}) => {
  const { link, errors, button, send, origin } = await connect(page, baseURL);
  try {
    const ask = (name: string, offset = 0) =>
      send("tools/call", { name, arguments: { query: "同じ言葉", offset } });
    const denied = await ask("word_history");
    expect(denied.result.isError).toBe(true);
    const general = await send("tools/call", {
      name: "practice_plan",
      arguments: { query: "同じ言葉", minutes: 5, goal: "listening" },
    });
    const fallback = JSON.parse(general.result.content[0].text);
    expect(fallback.suggestion).toBeTruthy();
    expect(fallback.evidence).toBeUndefined();
    expect(fallback.example).toBeUndefined();
    const matches = async (offset: number) => {
      const response = await ask("search_library", offset);
      expect(response.result.isError).toBe(false);
      return JSON.parse(response.result.content[0].text);
    };
    const first = await matches(0);
    expect(first.rows).toHaveLength(5);
    const last = await matches(first.nextOffset);
    expect(last.rows).toHaveLength(1);
    expect(last.nextOffset).toBeNull();
    const hit = last.rows[0];
    expect(hit).toMatchObject({
      startMs: 18000,
      quote: "同じ言葉をもう一度。",
      matchedBy: "Text",
      hasAudioTiming: true,
    });
    await confirmMoment(page, origin, hit.replay, hit.quote);
    await expect(page.locator(".reading-reader")).toHaveAttribute(
      "data-mode",
      "listen",
      { timeout: 20000 },
    );
    await expect(page.locator(".reader-timeline input")).toHaveValue("4000");
    await expect(page.locator(".coast-listen-copy")).toContainText(hit.quote);
    expect(page.url()).not.toContain(encodeURIComponent("同じ"));
    await expect(button("Revoke access")).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    link.close();
  }
});
