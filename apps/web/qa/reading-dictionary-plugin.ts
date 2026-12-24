import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

/**
 * Explicit local preview only. The worker has no socket, database or AI
 * credentials.
 */
export function readingDictionaryPlugin(): Plugin {
  let worker: ChildProcessWithoutNullStreams | undefined;
  let sequence = 0;
  const pending = new Map<
    number,
    {
      finish: (result: { status: number; body: unknown }) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  function stop() {
    const current = worker;
    worker = undefined;
    current?.kill();
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.finish({
        status: 503,
        body: { error: "Local dictionary stopped. Retry the lookup." },
      });
    }
    pending.clear();
  }
  function start() {
    if (worker) return worker;
    const child = spawn(
      "cargo",
      [
        "run",
        "--quiet",
        "--locked",
        "-p",
        "savi-cloud",
        "--example",
        "reading-study-preview",
      ],
      {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    worker = child;
    child.stderr.on("data", (data) => process.stderr.write(data));
    child.stdin.on("error", () => {
      if (worker === child) stop();
    });
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const result = JSON.parse(line);
        const request = pending.get(result.id);
        if (request) {
          clearTimeout(request.timer);
          pending.delete(result.id);
          request.finish(result);
        }
      } catch {
        /* Non-protocol output cannot become a dictionary result. */
      }
    });
    child.on("error", stop);
    child.on("exit", () => {
      if (worker === child) stop();
    });
    return child;
  }
  return {
    name: "isolated-reading-dictionary",
    apply: "serve",
    configureServer(server) {
      server.httpServer?.once("close", stop);
      server.middlewares.use("/__qa/reading-study", async (req, res) => {
        res.setHeader("content-type", "application/json");
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end("{}");
          return;
        }
        try {
          let raw = "";
          for await (const chunk of req) {
            raw += chunk.toString();
            if (Buffer.byteLength(raw) > 64 * 1024)
              throw new Error("Preview request is too large");
          }
          if (pending.size >= 64)
            throw new Error("Dictionary is busy. Retry shortly.");
          const body = JSON.parse(raw);
          const child = start();
          const id = ++sequence;
          const result = await new Promise<{ status: number; body: unknown }>(
            (finish) => {
              pending.set(id, { finish, timer: setTimeout(stop, 60_000) });
              child.stdin.write(JSON.stringify({ ...body, id }) + "\n");
            },
          );
          res.statusCode = result.status;
          res.end(JSON.stringify(result.body));
        } catch {
          res.statusCode = 503;
          res.end(
            JSON.stringify({
              error:
                "Local dictionary is unavailable. Restart the reading " +
                "preview and retry.",
            }),
          );
        }
      });
    },
  };
}
