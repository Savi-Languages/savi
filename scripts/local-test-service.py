#!/usr/bin/env python3
"""Run one persistent local test service (suitable for a macOS LaunchAgent).

Usage: local-test-service.py backend|proxy|database /absolute/runtime/directory
The runtime holds backend-env.json, savi-local-test, and a postgres cluster.
No source/production database configuration is inherited by the backend.
"""
import http.client
import http.server
import json
import os
from pathlib import Path
import sys


def run_backend(root):
    config = json.loads((root / "backend-env.json").read_text())
    # Configuration belongs to this test stack. Never inherit a seed request,
    # production DATABASE_URL, or development authentication from the shell.
    allowed = ("SUPABASE_", "SAVI_TEST_", "SAVI_OPENROUTER_", "SAVI_ANTHROPIC_",
               "SAVI_OPENSUBTITLES_", "OPENROUTER_",
               "GEMINI_", "GROQ_", "CEREBRAS_", "DEEPL_", "TMDB_")
    env = {key: value for key, value in os.environ.items()
           if not key.startswith(("SAVI_", "SUPABASE_")) and key != "DATABASE_URL"}
    env.update({key: str(value) for key, value in config.items()
                if key.startswith(allowed) or key in ("PORT", "SAVI_LOG")})
    binary = root / "savi-local-test"
    os.execve(str(binary), [str(binary)], env)


class Proxy(http.server.BaseHTTPRequestHandler):
    """Keep the desktop/extension's existing :8083 URL on the same data store."""
    protocol_version = "HTTP/1.1"

    def log_message(self, *_args):
        pass

    def forward(self):
        connection = http.client.HTTPConnection("127.0.0.1", 8080, timeout=120)
        headers = {key: value for key, value in self.headers.items()
                   if key.lower() not in ("host", "connection", "transfer-encoding")}
        try:
            body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            connection.request(self.command, self.path, body, headers)
            response = connection.getresponse()
            data = response.read()
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in ("connection", "transfer-encoding", "content-length"):
                    self.send_header(key, value)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (OSError, http.client.HTTPException, ValueError):
            self.send_error(502, "Local test backend unavailable")
        finally:
            connection.close()

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = forward


if __name__ == "__main__":
    mode, directory = sys.argv[1:]
    root = Path(directory).resolve(strict=True)
    if mode == "backend":
        run_backend(root)
    elif mode == "proxy":
        http.server.ThreadingHTTPServer(("127.0.0.1", 8083), Proxy).serve_forever()
    elif mode == "database":
        binary = json.loads((root / "service-config.json").read_text())["postgresBinary"]
        env = {**os.environ, "LC_ALL": "C", "LANG": "C"}
        os.execve(binary, [binary, "-D", str(root / "postgres")], env)
    else:
        raise SystemExit("expected backend, proxy, or database")
