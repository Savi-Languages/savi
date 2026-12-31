import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { smokeConfig, verifyDaemon, watchScreen } from "./windows-qa-smoke.mjs";

test("smoke uses an isolated identity and a loopback-only UI", () => {
  const config = smokeConfig();
  assert.equal(config.identifier, "dev.leoncao.savi.smoke");
  assert.equal(new URL(config.build.devUrl).hostname, "127.0.0.1");
  assert.throws(() => watchScreen("", "/ok"), /Missing desktop/);
});

function observe(id, daemon, screen) {
  const html = watchScreen("<body><main></main></body>", "/ok");
  assert.ok(html.startsWith("<body><main></main>"));
  const js = html.match(/<script type="module">([\s\S]+)<\/script>/)[1];
  const sent = [];
  let tick;
  const ready = runInNewContext(`(async () => { ${js} })()`, {
    URL,
    window: {
      __TAURI_INTERNALS__: {
        invoke: (key) => {
          if (key === "plugin:app|identifier") return id;
          assert.equal(key, "get_server_info");
          return daemon;
        },
      },
    },
    document: { getElementById: () => screen },
    fetch: (url, opts) => {
      sent.push([url, opts.method, opts.body, opts.headers["X-QA-Port"]]);
    },
    setInterval: (fn) => (tick = fn),
    clearInterval: () => (tick = undefined),
  });
  return { ready, sent, render: () => tick?.() };
}

test("requires native IPC and a rendered setup screen", async () => {
  const { identifier } = smokeConfig();
  const server = { url: "http://127.0.0.1:4030", token: "synthetic" };
  const screen = { innerText: "Starting up" };
  const run = observe(identifier, server, screen);
  await run.ready;
  run.render();
  assert.deepEqual(run.sent, []);
  screen.innerText = "Missing Supabase config. Set VITE_SUPABASE_URL";
  run.render();
  run.render();
  assert.deepEqual(run.sent, [["/ok", "POST", undefined, "4030"]]);
  for (const other of [
    observe("dev.leoncao.savi", server, screen),
    observe(identifier, {}, screen),
  ]) {
    await assert.rejects(other.ready, /isolated test shell/);
    assert.deepEqual(other.sent, []);
  }
});

test("checks a late-starting authenticated daemon", async () => {
  const calls = [];
  const request = async (url, opts) => {
    calls.push(url);
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.Authorization, "Bearer synthetic");
    if (calls.length === 1) throw Error("Not listening");
    return Response.json({ service: "savi-daemon" });
  };
  const now = async () => {};
  await verifyDaemon("4030", "synthetic", request, now);
  assert.deepEqual(calls, Array(2).fill("http://127.0.0.1:4030/v2/info"));
  await assert.rejects(verifyDaemon("80@host", "x", request, now), /port/);
  const wrong = async () => Response.json({ service: "other" });
  await assert.rejects(verifyDaemon("4030", "x", wrong, now), /No response/);
});
