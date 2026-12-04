"""Static server for the preview + POST /save?name=<file>.png to persist canvas captures into ./captures.

Local review helper only (binds 127.0.0.1)."""
import base64, http.server, os, re, sys, urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
CAP = os.path.join(ROOT, "captures")
os.makedirs(CAP, exist_ok=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        name = urllib.parse.parse_qs(u.query).get("name", [""])[0]
        if u.path != "/save" or not re.fullmatch(r"[A-Za-z0-9_.-]+\.png", name):
            self.send_error(400, "bad name"); return
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        data = base64.b64decode(body.split(",", 1)[1] if "," in body else body)
        with open(os.path.join(CAP, name), "wb") as f:
            f.write(data)
        self.send_response(200); self.end_headers(); self.wfile.write(f"saved {len(data)}".encode())


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
