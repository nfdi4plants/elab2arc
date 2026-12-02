#!/usr/bin/env python3
"""Minimal eLabFTW API v2 stand-in for hermetic tests, with CORS for the browser app.

The notebook is a JSON file re-read on every request, so a test edits entries by rewriting it:
  {"users": [...], "experiments": {"101": {...entry...}}, "items": {"5": {...}}}
Served: GET /api/v2/users, /api/v2/{experiments|items}, /api/v2/{experiments|items}/<id>
(404 with eLabFTW's error shape for unknown ids). Anything else under /api/v2/ returns [].

With --token, requests whose Authorization header is not exactly that token get 401, like eLabFTW.

Usage: elabftw_mock_server.py --notebook FILE --port PORT [--token TOKEN]
"""
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Accept, Content-Type, Origin, X-Requested-With",
}


class Handler(BaseHTTPRequestHandler):
    notebook = None
    token = None

    def log_message(self, fmt, *args):
        pass

    def reply(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        path = urlsplit(self.path).path
        if not path.startswith("/api/v2/"):
            return self.reply(404, {"code": 404, "message": "Not Found"})
        if self.token is not None and self.headers.get("Authorization") != self.token:
            return self.reply(401, {"code": 401, "message": "Unauthorized", "description": "No valid API key"})
        with open(self.notebook, encoding="utf-8") as fh:
            data = json.load(fh)
        parts = [p for p in path[len("/api/v2/"):].split("/") if p]
        if parts == ["users"]:
            return self.reply(200, data.get("users", []))
        if len(parts) in (1, 2) and parts[0] in ("experiments", "items"):
            entries = data.get(parts[0], {})
            if len(parts) == 1:
                return self.reply(200, list(entries.values()))
            entry = entries.get(parts[1])
            if entry is None:
                return self.reply(404, {"code": 404, "message": "Not Found", "description": "Nothing to show with this id"})
            return self.reply(200, entry)
        return self.reply(200, [])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--notebook", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--token")
    args = parser.parse_args()
    Handler.notebook = args.notebook
    Handler.token = args.token
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"elabftw mock ready on http://127.0.0.1:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
