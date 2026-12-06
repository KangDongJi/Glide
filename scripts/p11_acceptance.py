"""디버그 앱의 실제 IPC와 탭별 CodeMirror 편집 이력을 확인한다."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager



@contextmanager
def temporary_workspace():
    directory = tempfile.TemporaryDirectory(prefix="mdv-p11-")
    try:
        yield Path(directory.name)
    finally:
        deadline = time.monotonic() + 5
        while True:
            try:
                directory.cleanup()
                break
            except PermissionError:
                if os.name != "nt" or time.monotonic() >= deadline:
                    raise
                time.sleep(0.1)


def run_case(exe, args, env, report):
    report.unlink(missing_ok=True)
    app = subprocess.Popen([str(exe), *(str(arg) for arg in args)], env=env)
    try:
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if report.is_file():
                try:
                    data = json.loads(report.read_text(encoding="utf-8"))
                except (json.JSONDecodeError, OSError):
                    time.sleep(0.1)
                    continue
                if data.get("phase") == "p11":
                    return data
            time.sleep(0.1)
        raise SystemExit("P11 자체 보고서가 생성되지 않았습니다")
    finally:
        if app.poll() is None:
            app.terminate()
            app.wait(timeout=10)


def main():
    repo = Path(__file__).resolve().parents[1]
    exe = (
        repo / "src-tauri/target/debug/md-viewer.exe"
        if os.name == "nt"
        else repo / "src-tauri/target/debug/bundle/macos/Glide.app/Contents/MacOS/md-viewer"
    )
    if not exe.is_file():
        raise SystemExit(f"디버그 앱이 없습니다: {exe}")
    with temporary_workspace() as root:
        first, second, report = (root / name for name in ("a.md", "b.md", "report.json"))
        first.write_text("# A\n", encoding="utf-8")
        second.write_text("# B\n", encoding="utf-8")
        env = os.environ.copy()
        env.update(MDV_SELFTEST=str(report), MDV_P11_CASE="edit", MDV_SELFTEST_DATA=str(root / "data"))
        edited = run_case(exe, [first, second], env, report)
        env["MDV_P11_CASE"] = "restore"
        restored = run_case(exe, [root], env, report)
        saved_root = root / "saved-tabs"
        saved_root.mkdir()
        documents = [saved_root / f"tab-{number}.md" for number in range(1, 10)]
        for document in documents:
            document.write_text(f"# {document.stem}\n", encoding="utf-8")
        env.update(MDV_P11_CASE="saved-tab", MDV_SELFTEST_DATA=str(root / "saved-data"))
        saved_tab = run_case(exe, documents, env, report)
        checks = {**edited["checks"], **restored["checks"], **saved_tab["checks"]}
        print(json.dumps({"checks": checks, "editError": edited.get("error"), "savedTabError": saved_tab.get("error")}, ensure_ascii=False))
        names = {"twoTabs", "otherTabClean", "draft", "draftPreview", "sourceOnlyDeferred", "readAfterEdit", "undo", "duplicate", "restoredOrder", "restoredActive", "nativeCloseTab", "savedTabUndo"}
        return 0 if checks.keys() == names and all(checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main())
