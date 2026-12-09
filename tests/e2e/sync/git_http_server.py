#!/usr/bin/env python3
"""Local stand-in for a DataHUB/GitLab instance, for the hermetic incremental-sync E2E test.

Serves, with CORS headers so the browser app can talk to it directly (no CORS proxy):
  * git smart HTTP (clone/fetch/push) for every bare repo under --root, via `git http-backend`
  * the two GitLab REST calls the app makes on load: GET /api/v4/user, GET /api/v4/projects
  * GitLab's LFS batch endpoint answered with 501, so the app takes its documented
    "LFS upload failed -> plain git add" fallback instead of contacting any real host

Test-only: binds to 127.0.0.1, no authentication, every repo under --root is readable and
writable (push enabled via REMOTE_USER) by any local process while it runs.

Usage: git_http_server.py --root DIR --port PORT [--extra-project NAME ...]
"""
import argparse
import json
import os
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlsplit

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Git-Protocol, PRIVATE-TOKEN, X-Requested-With, Origin",
    "Access-Control-Expose-Headers": "Content-Type, Content-Length",
}

USER = {"id": 1, "name": "Sync Tester", "username": "synctester", "commit_email": "sync@example.test"}


class Handler(BaseHTTPRequestHandler):
    root = None
    extra_projects = []

    def log_message(self, fmt, *args):  # quiet unless debugging
        if os.environ.get("GIT_SERVER_DEBUG"):
            super().log_message(fmt, *args)

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        for k, v in CORS_HEADERS.items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        for k, v in CORS_HEADERS.items():
            self.send_header(k, v)
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()

    def do_GET(self):
        self.route()

    def do_POST(self):
        self.route()

    def route(self):
        parts = urlsplit(self.path)
        if parts.path == "/api/v4/user":
            return self.send_json(200, USER)
        if parts.path == "/api/v4/projects":
            repos = sorted(d for d in os.listdir(self.root) if d.endswith(".git"))
            base = f"http://{self.headers.get('Host')}"
            projects = [{
                "id": i + 1, "name": r[:-4], "path": r[:-4], "path_with_namespace": f"tester/{r[:-4]}",
                "http_url_to_repo": f"{base}/{r}", "web_url": f"{base}/{r[:-4]}",
                "visibility": "private", "last_activity_at": "2026-11-30T00:00:00Z", "description": "",
            } for i, r in enumerate(repos)]
            # Fake projects that have no repository behind them: they only exist in
            # the listing, so a test can use an awkward project name.
            for extra in self.extra_projects:
                projects.append({
                    "id": len(projects) + 1, "name": extra, "path": extra,
                    "path_with_namespace": f"tester/{extra}",
                    "http_url_to_repo": f"{base}/{extra}.git", "web_url": f"{base}/{extra}",
                    "visibility": "private", "last_activity_at": "2026-11-30T00:00:00Z", "description": "",
                })
            return self.send_json(200, projects)
        if parts.path.startswith("/api/v4/projects/"):
            rest = parts.path[len("/api/v4/projects/"):]
            is_commits = rest.endswith("/repository/commits")
            proj_id = unquote(rest[:-len("/repository/commits")] if is_commits else rest).strip("/")
            repo_name = proj_id.split("/")[-1]
            repo_dir = os.path.join(self.root, f"{repo_name}.git")
            if not os.path.isdir(repo_dir):
                return self.send_json(404, {"message": "404 Project Not Found"})
            rev = subprocess.run(["git", "-C", repo_dir, "rev-parse", "--verify", "HEAD"], capture_output=True, text=True)
            head_sha = rev.stdout.strip() if rev.returncode == 0 else ""
            if is_commits:
                return self.send_json(200, [{"id": head_sha}] if head_sha else [])
            return self.send_json(200, {
                "id": 1,
                "name": repo_name,
                "path": repo_name,
                "empty_repo": not bool(head_sha),
            })
        if parts.path.endswith("/info/lfs/objects/batch"):
            return self.send_json(501, {"message": "LFS not available on the local test server"})
        if ".." in parts.path.split("/") or "\\" in parts.path:
            return self.send_json(400, {"message": "invalid path"})
        return self.git_backend(parts)

    def git_backend(self, parts):
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length) if length else b""
        env = {
            **os.environ,
            "GIT_PROJECT_ROOT": self.root,
            "GIT_HTTP_EXPORT_ALL": "1",
            "REQUEST_METHOD": self.command,
            "PATH_INFO": parts.path,
            "QUERY_STRING": parts.query,
            "CONTENT_TYPE": self.headers.get("Content-Type", ""),
            "CONTENT_LENGTH": str(len(body)),
            "REMOTE_USER": "synctester",  # enables receive-pack (push)
            "REMOTE_ADDR": "127.0.0.1",
            "GIT_PROTOCOL": self.headers.get("Git-Protocol", ""),
        }
        proc = subprocess.run(["git", "http-backend"], input=body, env=env, capture_output=True)
        if proc.stderr and os.environ.get("GIT_SERVER_DEBUG"):
            print(proc.stderr.decode(errors="replace"), flush=True)
        out = proc.stdout
        if not out:
            return self.send_json(500, {"message": "git http-backend produced no output"})
        head, _, payload = out.partition(b"\r\n\r\n")
        if not _:
            head, _, payload = out.partition(b"\n\n")
        status, headers = 200, []
        for line in head.decode("latin-1").splitlines():
            if not line.strip():
                continue
            key, _, value = line.partition(":")
            if key.lower() == "status":
                status = int(value.strip().split()[0])
            elif key.lower() in ("content-length", "transfer-encoding", "connection"):
                continue  # this server sets the framing itself
            else:
                headers.append((key.strip(), value.strip()))
        self.send_response(status)
        for k, v in CORS_HEADERS.items():
            self.send_header(k, v)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True)
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--extra-project", action="append", default=[], metavar="NAME",
                        help="extra fake project name to add to the /projects listing (repeatable)")
    args = parser.parse_args()
    Handler.root = os.path.abspath(args.root)
    Handler.extra_projects = args.extra_project
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    print(f"git server ready on http://127.0.0.1:{args.port} root={Handler.root}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
