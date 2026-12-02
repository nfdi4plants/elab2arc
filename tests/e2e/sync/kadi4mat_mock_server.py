#!/usr/bin/env python3
"""Minimal Kadi4Mat REST API v1 stand-in for hermetic multi-ELN browser E2E tests.

Serves, with CORS headers for the browser app:
  * GET /api/v1/users/me
  * GET /api/v1/records[?query=...]
  * GET /api/v1/records/<id>
  * GET /api/v1/records/<id>/files
  * GET /api/v1/records/<id>/files/<fid>/download

Usage: kadi4mat_mock_server.py --data FILE --port PORT [--token TOKEN]
"""
import argparse
import base64
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Accept, Content-Type, Origin, X-Requested-With",
}


class Handler(BaseHTTPRequestHandler):
    data_file = None
    token = None

    def log_message(self, fmt, *args):
        pass

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_bytes(self, status, payload, content_type="application/octet-stream"):
        self.send_response(status)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in CORS.items():
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        parsed = urlsplit(self.path)
        if not parsed.path.startswith("/api/v1/"):
            return self.send_json(404, {"description": "Not Found"})
        if self.token is not None and self.headers.get("Authorization") != f"Bearer {self.token}":
            return self.send_json(401, {"description": "Invalid Kadi4Mat token"})

        with open(self.data_file, encoding="utf-8") as fh:
            data = json.load(fh)

        parts = [p for p in parsed.path[len("/api/v1/"):].split("/") if p]
        if parts == ["users", "me"]:
            return self.send_json(200, data.get("user", {"id": 1, "displayname": "Kadi Tester"}))

        records = data.get("records", {})
        if parts == ["records"]:
            q = (parse_qs(parsed.query).get("query") or [""])[0].strip().lower()
            items = list(records.values())
            if q:
                items = [
                    r for r in items
                    if q in (r.get("title") or "").lower() or q in (r.get("identifier") or "").lower()
                ]
            return self.send_json(200, {"items": items, "_pagination": {"total_items": len(items)}})

        if len(parts) >= 2 and parts[0] == "records":
            rec_id = parts[1]
            rec = records.get(rec_id)
            if rec is None:
                return self.send_json(404, {"description": f"Record {rec_id} not found"})
            if len(parts) == 2:
                return self.send_json(200, rec)
            files = data.get("files", {}).get(rec_id, [])
            if parts[2:] == ["files"]:
                meta = [{k: v for k, v in f.items() if k not in ("content_b64", "content")} for f in files]
                return self.send_json(200, {"items": meta})
            if len(parts) == 5 and parts[2] == "files" and parts[4] == "download":
                fid = parts[3]
                match = next((f for f in files if str(f.get("id")) == fid), None)
                if match is None:
                    return self.send_json(404, {"description": f"File {fid} not found"})
                if "content_b64" in match:
                    raw = base64.b64decode(match["content_b64"])
                else:
                    raw = (match.get("content") or "").encode("utf-8")
                return self.send_bytes(200, raw, match.get("mimetype") or "application/octet-stream")

        return self.send_json(404, {"description": "Endpoint not found"})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--token")
    args = parser.parse_args()
    Handler.data_file = args.data
    Handler.token = args.token
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"kadi4mat mock ready on http://127.0.0.1:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
