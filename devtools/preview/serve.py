"""디자인 시안과 앱 검증 화면을 브라우저에서 제공한다.

  python3 -I devtools/preview/serve.py [포트=8766]
  http://localhost:8766/preview                       디자인 시안
  http://localhost:8766/app-preview?platform=windows   실제 UI 검증
  http://localhost:8766/app-preview?empty=1            실제 UI 빈 화면 검증

/preview는 prototypes/glide-ui.html을 제공한다.
/app-preview는 ui/index.html에 <base href="/ui/">와 mock-tauri.js를 넣어 제공하고,
/mdlocal/<grant>/<경로> 는 devtools/preview/workspace/ 의 이미지를 제공한다.
"""
import http.server
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[2]
WORKSPACE = ROOT / "devtools/preview/workspace"


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        request = urlsplit(self.path)
        path = request.path
        if path in ("/", "/prototypes/glide-ui.html", "/prototypes/md-viewer-ui.html"):
            self.send_response(302)
            self.send_header("Location", "/preview" + ("?" + request.query if request.query else ""))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in ("/preview", "/app-preview"):
            self.send_html(path)
            return
        if path.startswith("/mdlocal/"):
            return self.send_image(path)
        super().do_GET()

    def send_html(self, path):
        if path == "/preview":
            body = (ROOT / "prototypes/glide-ui.html").read_bytes()
        else:
            html = (ROOT / "ui/index.html").read_text(encoding="utf-8")
            inject = '<base href="/ui/">\n<script src="/devtools/preview/mock-tauri.js"></script>\n'
            html = html.replace("<head>", "<head>\n" + inject, 1)
            body = html.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_image(self, path):
        rel = unquote(path[len("/mdlocal/"):]).split("/", 1)[-1]
        target = (WORKSPACE / rel).resolve()
        if WORKSPACE.resolve() not in target.parents or not target.is_file():
            self.send_error(404)
            return
        body = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(str(target)))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
