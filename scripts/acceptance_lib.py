"""수용 시험 스크립트 공통 하네스 (macOS·Windows 디버그 빌드)."""
from __future__ import annotations

import atexit
from contextlib import contextmanager
import json
import os
from pathlib import Path
import signal
import struct
import subprocess
import sys
import tempfile
import time
import zlib

ROOT = Path(__file__).resolve().parent.parent
APP_BIN = ROOT / (
    "src-tauri/target/debug/md-viewer.exe"
    if os.name == "nt"
    else "src-tauri/target/debug/bundle/macos/Glide.app/Contents/MacOS/md-viewer"
)


def bring_to_front(pid: int) -> None:
    """macOS에서 가려진 WKWebView의 rAF 중단을 막기 위해 시험 프로세스만 전면으로 가져온다."""
    if sys.platform != "darwin":
        return
    script = f'tell application "System Events" to set frontmost of (first process whose unix id is {pid}) to true'
    for _ in range(20):
        time.sleep(0.25)
        if subprocess.run(["osascript", "-e", script], capture_output=True).returncode == 0:
            return


def stop_process(proc) -> None:
    """지정한 앱 프로세스 PID만 종료한다 (사용자의 일반 앱은 건드리지 않음)."""
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.send_signal(signal.SIGTERM)
        proc.wait(3)
    except (ProcessLookupError, subprocess.TimeoutExpired, OSError):
        try:
            proc.kill()
            proc.wait(2)
        except OSError:
            pass


@contextmanager
def temporary_workspace(prefix: str, on_exit=None):
    """임시 작업 폴더를 만들고, Windows 파일 잠금이 풀릴 때까지 재시도하며 정리한다."""
    directory = tempfile.TemporaryDirectory(prefix=prefix)
    try:
        yield Path(directory.name).resolve()
    finally:
        if on_exit is not None:
            on_exit()
        deadline = time.monotonic() + 5.0
        while True:
            try:
                directory.cleanup()
                break
            except PermissionError:
                if os.name != "nt" or time.monotonic() >= deadline:
                    raise
                time.sleep(0.1)


def read_json_report(path: Path):
    """보고서 JSON을 읽는다. 교체 직후의 일시적 부재·잠금·불완전 JSON은 None으로 반환한다."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, PermissionError, json.JSONDecodeError, OSError):
        return None


def make_tiny_png() -> bytes:
    """외부 의존성 없이 유효한 2×2 RGBA PNG 바이트를 생성한다."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", 2, 2, 8, 6, 0, 0, 0)
    raw = b"\x00" + (b"\x45\x45\xcf\xff" * 2) + b"\x00" + (b"\x22\x96\x6a\xff" * 2)
    idat = zlib.compress(raw)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


class AcceptanceRunner:
    """디버그 앱 실행, 자체 보고서 폴링, 판정 집계를 담당하는 공통 실행기."""

    def __init__(self, tag: str):
        self.tag = tag
        self.report_path = Path(tempfile.gettempdir()) / f"mdv-{tag}-report-{os.getpid()}.json"
        self.results = []
        self.proc = None
        atexit.register(self.cleanup)

    def check(self, name: str, ok: bool, detail: str = "") -> bool:
        passed = bool(ok)
        self.results.append((name, passed, detail))
        print(f"{'PASS' if passed else 'FAIL'}  {name}  {detail}", flush=True)
        return passed

    def stop_app(self) -> None:
        stop_process(self.proc)
        self.proc = None

    def launch(self, cli_args, data_dir: Path | None = None, extra_env: dict | None = None, front: bool = False):
        if not APP_BIN.is_file():
            raise SystemExit(f"디버그 앱이 없습니다: {APP_BIN}")
        self.stop_app()
        self.report_path.unlink(missing_ok=True)
        env = dict(os.environ, MDV_SELFTEST=str(self.report_path))
        if data_dir is not None:
            env["MDV_SELFTEST_DATA"] = str(data_dir)
        if extra_env:
            env.update(extra_env)
        args = [str(APP_BIN), *(str(a) for a in cli_args)]
        self.proc = subprocess.Popen(args, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if front:
            bring_to_front(self.proc.pid)
        return self.proc

    def launch_doc(self, doc: Path, **kwargs):
        return self.launch([doc], **kwargs)

    def read_report(self):
        return read_json_report(self.report_path)

    def wait_report(self, pred, timeout: float = 25.0, interval: float = 0.05):
        end = time.time() + timeout
        while time.time() < end:
            report = self.read_report()
            if report is not None and pred(report):
                return report
            time.sleep(interval)
        return self.read_report()

    def cleanup(self) -> None:
        self.stop_app()
        self.report_path.unlink(missing_ok=True)

    def finish(self) -> None:
        self.cleanup()
        failed = [r for r in self.results if not r[1]]
        print(f"\n결과: {len(self.results) - len(failed)}/{len(self.results)} 통과")
        sys.exit(1 if failed else 0)
