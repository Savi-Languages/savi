import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isMain } from "./is-main.mjs";
import { checkSharedNotices } from "./client-notices.mjs";

const id = "dev.leoncao.savi.smoke";
const port = 25871;
const host = "127.0.0.1";

export function smokeConfig() {
  return { identifier: id, build: { devUrl: `http://${host}:${port}` } };
}

// Keep the built desktop entry point intact. Observe the first-run screen
// from the QA page only. The host checks the daemon separately.
export function watchScreen(html, callback) {
  if (!html.includes("</body>")) throw Error("Missing desktop page body");
  return html.replace(
    "</body>",
    `<script type="module">
      const { invoke } = window.__TAURI_INTERNALS__;
      const id = await invoke("plugin:app|identifier");
      const daemon = await invoke("get_server_info");
      if (id !== ${JSON.stringify(id)} || !daemon.url || !daemon.token)
        throw Error("Not the isolated test shell");
      const timer = setInterval(() => {
        const root = document.getElementById("root");
        if (!root?.innerText.includes("Missing Supabase config")) return;
        clearInterval(timer);
        fetch(${JSON.stringify(callback)}, {
          method: "POST",
          headers: { "X-QA-Port": new URL(daemon.url).port },
        });
      }, 100);
    </script></body>`,
  );
}

export async function verifyDaemon(port, token, request = fetch, wait = delay) {
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535)
    throw Error("Invalid local port");
  for (let attempt = 0; attempt < 20; attempt++) {
    const info = await request(`http://${host}:${port}/v2/info`, {
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
      signal: AbortSignal.timeout(1500),
    }).catch(() => null);
    if (info?.ok && (await info.json()).service === "savi-daemon") return;
    await wait(250);
  }
  throw Error("No response from the QA daemon");
}

async function run() {
  if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true")
    throw Error("Run on a disposable Windows CI runner");
  const dir = join(process.env.APPDATA, id);
  mkdirSync(dir);
  const library = join(dir, "library");
  mkdirSync(library);
  const token = randomUUID();
  writeFileSync(
    join(dir, "daemon.json"),
    JSON.stringify({
      port: 4030,
      token,
      library_dir: library,
      db_path: join(dir, "savi.db"),
      default_lang: "ja",
      anki_url: "http://127.0.0.1:8765",
      cloud_url: "http://127.0.0.1:25869",
      auto_download_model: false,
    }),
    { flag: "wx" },
  );
  const dist = resolve("apps/desktop/dist");
  const notices = join(dist, "THIRD_PARTY_NOTICES.txt");
  checkSharedNotices(readFileSync(notices, "utf8"));
  const callback = "/" + randomUUID();
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const page = watchScreen(html, callback);
  const types = { js: "text/javascript", css: "text/css", woff2: "font/woff2" };
  const ready = Promise.withResolvers();
  const server = createServer((req, res) => {
    if (req.method === "POST" && req.url === callback) {
      res.writeHead(204).end();
      ready.resolve(req.headers["x-qa-port"]);
    } else if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" }).end(page);
    } else if (/^\/assets\/[\w.-]+\.(js|css|woff2)$/.test(req.url)) {
      const type = types[req.url.split(".").at(-1)];
      try {
        const asset = readFileSync(join(dist, req.url));
        res.writeHead(200, { "Content-Type": type }).end(asset);
      } catch {
        res.writeHead(404).end();
      }
    } else res.writeHead(404).end();
  });
  server.listen(port, host);
  await once(server, "listening");
  const shell = spawn(resolve("target/debug/savi.exe"), [], {
    windowsHide: true,
    stdio: "ignore",
  });
  shell.on("error", ready.reject);
  shell.on("exit", () => ready.reject(Error("QA shell quit during startup")));
  const timer = setTimeout(
    () => ready.reject(Error("No rendered desktop screen")),
    90_000,
  );
  try {
    await verifyDaemon(await ready.promise, token);
    console.log("Verified Windows setup screen, IPC and live local daemon");
  } finally {
    clearTimeout(timer);
    shell.kill();
    server.close();
    server.closeAllConnections();
  }
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === "--config")
    console.log(JSON.stringify(smokeConfig()));
  else await run();
}
