import { expect, test } from "@playwright/test";
import { once } from "node:events";
import { appLink } from "../../../../scripts/savi-mcp-link.mjs";
import { server } from "../../../../scripts/savi-mcp.mjs";

test("assistant citation opens the correct repeated recording", async ({
  page,
  context,
  baseURL,
}) => {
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
  await page.goto("/qa/reading.html?shows&library&repeatCue&assistantPilot", {
    waitUntil: "domcontentloaded",
    timeout: 110000,
  });
  expect(errors).toEqual([]);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page
    .getByRole("checkbox", { name: /Transcript excerpts/ })
    .check({ timeout: 60000 });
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
    const ask = (name: string, offset = 0) =>
      send("tools/call", { name, arguments: { query: "同じ言葉", offset } });
    const denied = await ask("word_history");
    expect(denied.result.isError).toBe(true);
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
      hasAudioTiming: true,
    });
    const replay = new URL(hit.replay);
    expect(replay.origin).toBe("http://127.0.0.1:31791");
    expect(replay.pathname).not.toContain("同じ");
    await expect(button("Open cited moment")).toHaveCount(0);
    const confirmation = await context.newPage();
    await confirmation.goto(origin + replay.pathname);
    await expect(confirmation.locator("body")).not.toContainText(hit.quote);
    await confirmation
      .getByRole("button", { name: "Show this moment in Soak" })
      .click();
    await expect(confirmation.locator("body")).toContainText("Return to");
    await confirmation.close();
    await button("Open cited moment").press("Enter");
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
