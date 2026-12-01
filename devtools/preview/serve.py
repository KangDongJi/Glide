"""디자인 미리보기 서버: 실제 ui/ 파일을 모의 Tauri API와 함께 브라우저에서 띄운다.

  python3 -I devtools/preview/serve.py [포트=8766]
  http://localhost:8766/preview            기본 (문서 열림)
  http://localhost:8766/preview?empty=1    빈 화면
  http://localhost:8766/preview?platform=windows

/preview 는 ui/index.html에 <base href="/ui/">와 mock-tauri.js를 끼워 넣어 제공하고,
/mdlocal/<grant>/<경로> 는 devtools/preview/workspace/ 의 이미지를 제공한다.
"""
import http.server
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKSPACE = ROOT / "devtools/preview/workspace"


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in ("/", "/preview"):
            html = (ROOT / "ui/index.html").read_text(encoding="utf-8")
            inject = '<base href="/ui/">\n<script src="/devtools/preview/mock-tauri.js"></script>\n'
            html = html.replace("<head>", "<head>\n" + inject, 1)
            body = html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path.startswith("/mdlocal/"):
            from urllib.parse import unquote
            rel = unquote(path[len("/mdlocal/"):]).split("/", 1)[-1]
            target = (WORKSPACE / rel).resolve()
            if WORKSPACE.resolve() in target.parents and target.is_file():
                body = target.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", self.guess_type(str(target)))
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_error(404)
            return
        super().do_GET()

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8766
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
