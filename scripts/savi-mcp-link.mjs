// Local pilot. The app polls for one bounded query at a time. Private data
// is never cached by the adapter or used for another assistant request.
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";

const origins = new Set([
  "http://tauri.localhost",
  "https://tauri.localhost",
  "tauri://localhost",
]);

export function appLink(pair, port = 31791) {
  if (!/^[0-9a-f]{64}$/.test(pair ?? "")) return;
  const key = Buffer.from(pair, "hex");
  const mac = (data) => createHmac("sha256", key).update(data).digest();
  let waiting;
  let highlight;
  const seen = new Map();
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const origin = req.headers.origin;
    const deny = () => {
      res.writeHead(403);
      res.end();
    };
    const host = "127.0.0.1:" + server.address().port;
    if (req.headers.host !== host) return deny();
    const citation = /^\/moment\/([0-9a-f-]{36})$/.exec(req.url);
    if (citation) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; form-action 'self'",
      );
      if (req.method === "GET")
        return res.end(
          '<title>Soak</title><form method="post">' +
            "<button>Show this moment in Soak</button></form>",
        );
      if (req.method !== "POST" || origin !== "http://" + host) return deny();
      highlight = citation[1];
      return res.end("Return to your connected Soak session to open the line.");
    }
    if (!origins.has(origin) || req.url !== "/query") return deny();
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type,X-Soak");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }
    if (
      req.method !== "POST" ||
      req.headers["content-type"] !== "application/json"
    )
      return deny();
    let body = "";
    try {
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 24000) return deny();
      }
      const tag = Buffer.from(req.headers["x-soak"] ?? "", "hex");
      if (tag.length !== 32 || !timingSafeEqual(mac("app:" + body), tag))
        return deny();
      const { nonce, id, answer } = JSON.parse(body);
      if (typeof nonce !== "string" || nonce.length !== 36) return deny();
      const now = Date.now();
      for (const [token, time] of seen)
        if (now - time > 60000) seen.delete(token);
      const at = JSON.parse(body).at;
      if (
        !Number.isSafeInteger(at) ||
        Math.abs(now - at) > 30000 ||
        seen.has(nonce) ||
        seen.size > 200
      )
        return deny();
      seen.set(nonce, now);
      if (id && waiting?.id === id) waiting.finish(answer);
      const response = JSON.stringify({
        nonce,
        highlight,
        request: waiting && { id: waiting.id, ...waiting.query },
      });
      highlight = undefined;
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Access-Control-Expose-Headers", "X-Soak");
      res.setHeader("X-Soak", mac("adapter:" + response).toString("hex"));
      res.end(response);
    } catch {
      deny();
    }
  });
  server.on("error", () => waiting?.finish());
  server.listen(port, "127.0.0.1");
  server.unref();
  return {
    server,
    read(query) {
      if (waiting || !server.listening) return;
      return new Promise((resolve) => {
        const timer = setTimeout(() => finish(), 12000);
        function finish(result) {
          clearTimeout(timer);
          waiting = undefined;
          resolve(result);
        }
        waiting = { id: randomUUID(), query, finish };
      });
    },
    close() {
      waiting?.finish();
      server.close();
      server.closeAllConnections();
      key.fill(0);
    },
  };
}
