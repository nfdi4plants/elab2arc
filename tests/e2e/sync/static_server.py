#!/usr/bin/env python3
"""Static file server for tests that logs, per request, the path, Referer and Cookie headers,
so a test can prove that no credential ever reaches the app's web host.

Usage: static_server.py --root DIR --port PORT    (prints one JSON line per request)
"""
import argparse
import functools
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(json.dumps({"path": self.path, "referer": self.headers.get("Referer"),
                          "cookie": self.headers.get("Cookie")}), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True)
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    handler = functools.partial(Handler, directory=args.root)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    print(f"static server ready on http://127.0.0.1:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
