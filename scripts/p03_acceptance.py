"""P03 편집 수용 시험 (SPEC §10 P03, macOS·Windows 디버그 빌드).

매 시험마다 임시 워크스페이스와 디버그 앱 프로세스를 새로 만든다.
"""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import APP_BIN, read_json_report, stop_process, temporary_workspace


def lock_for_read(path: Path):
    # Windows에서 읽기는 허용하지만 교체 단계의 삭제 공유는 허용하지 않는다.
    import ctypes
    from ctypes import wintypes
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateFileW.argtypes = [
        wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
        wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE,
    ]
    kernel.CreateFileW.restype = wintypes.HANDLE
    handle = kernel.CreateFileW(str(path), 0x80000000, 1, None, 3, 0x80, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    return lambda: kernel.CloseHandle(handle)


BLOCK_ORIGINAL = (
    "---\ntitle: 시험\ntags: [a, b]\n---\n# 제목\n\n첫 문단입니다.\n\n"
    "| 이름 | 값 |\n|---|---|\n| a | 1 |\n"
).encode()
BLOCK_SAVED = (
    "---\ntitle: 시험\ntags: [a, b]\n---\n# 제목\n\n블록 첫 문단입니다.\n\n"
    "| 이름 | 값 |\n|---|---|\n| a | 2 \\| 3 |\n"
).encode()


def run_case(root: Path, name: str, case: str, original: bytes, stage: int | None = None):
    if not APP_BIN.is_file():
        raise RuntimeError(f"디버그 앱이 없습니다: {APP_BIN}")
    work = root / name
    work.mkdir()
    doc = work / "A.md"
    doc.write_bytes(original)
    (work / "B.md").write_text("# 문서 B", encoding="utf-8")
    if case == "readonly":
        doc.chmod(0o444)
    report = work / "report.json"
    data = work / "data"
    env = dict(os.environ, MDV_SELFTEST=str(report), MDV_P2_CASE=case, MDV_SELFTEST_DATA=str(data))
    if stage:
        env["MDV_SAVE_STEP"] = str(stage)
    marker = report.with_suffix(".checkpoint")
    external = "외부에서 쓴 버전".encode()
    unlock = lock_for_read(doc) if case == "locked" else None
    with subprocess.Popen([str(APP_BIN), str(doc)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE) as proc:
        try:
            for _ in range(400):
                if marker.exists():
                    doc.write_bytes(external)
                    marker.unlink()
                if report.exists():
                    result = read_json_report(report)
                    if result and result.get("phase") == "checkpoint":
                        # 앱이 편집 중임을 알림 → 외부 프로그램처럼 UTF-16(BOM)·CRLF로 다시 저장
                        report.unlink()
                        doc.write_bytes(b"\xff\xfe" + "# 외부 변경\r\n".encode("utf-16-le"))
                        continue
                    if result and result.get("phase") == "checkpoint_same_text":
                        # 정규화 텍스트는 같고 형식(UTF-8 BOM + CRLF)만 다른 파일로 외부 교체
                        report.unlink()
                        doc.write_bytes(b"\xef\xbb\xbf" + original.replace(b"\n", b"\r\n"))
                        continue
                    if result and result.get("phase") == "checkpoint_delete":
                        # Dirty 문서를 외부에서 삭제
                        report.unlink()
                        doc.unlink()
                        continue
                    if result and result.get("phase") == "checkpoint_recreate":
                        # 삭제된 Dirty 문서를 외부에서 다시 생성
                        report.unlink()
                        doc.write_bytes("# 외부 재생성\n".encode())
                        continue
                    if result is not None:
                        break
                if proc.poll() is not None:
                    raise RuntimeError(f'앱 종료 {proc.returncode}: {proc.stderr.read().decode(errors="replace")[-450:]}')
                time.sleep(0.05)
            else:
                raise RuntimeError("자체 보고서 시간 초과")
            ok = bool(result.get("ok")) and result.get("test") == case
            raw = doc.read_bytes()
            if case in ("roundtrip", "encoding", "readonly", "locked", "edit_entry"):
                ok = ok and raw == original
            if case in ("late", "switch"):
                ok = ok and raw == "첫 편집".encode() + original
            if case == "conflict":
                ok = ok and raw == external
            if case in ("readonly", "locked", "conflict"):
                ok = ok and any(p.read_text(encoding="utf-8") == result["text"] for p in (data / "recovery").rglob("*.md"))
            if case == "keepformat":
                ok = ok and raw == "편집본 ".encode() + original
            if case == "keepformat_same_text":
                ok = ok and raw == original
            if case == "dirty_delete_recreate":
                ok = ok and raw == "미저장 ".encode() + original
            if case == "block":
                ok = ok and raw == BLOCK_SAVED
            if case == "paste":
                files = list((work / "assets").glob("*.png"))
                ok = ok and len(files) == 2 and all(p.read_bytes().startswith(b"\x89PNG\r\n\x1a\n") for p in files)
            return ok, result.get("error") or result.get("status", "")
        finally:
            if unlock:
                unlock()
            if case == "readonly":
                doc.chmod(0o644)
            stop_process(proc)


def main():
    original = "# 원본\n".encode()
    cp949 = "# 한글\r\n".encode("cp949")
    cases = [
        ("① UTF-8", "roundtrip", original),
        ("① BOM", "roundtrip", b"\xef\xbb\xbf" + original),
        ("① CRLF", "roundtrip", b"a\r\nb\r\n"),
        ("① CP949", "roundtrip", cp949),
        ("② CP949 표현 불가", "encoding", cp949),
        ("③ 저장 중 입력", "late", original),
        ("④ A 응답과 B 편집", "switch", original),
        ("⑤ 검사 3", "conflict", original, 3),
        ("⑤ 검사 5", "conflict", original, 5),
        ("⑥ 읽기 전용 복구", "readonly", original),
        ("⑦ 연속 이미지", "paste", original),
        ("⑧ 충돌 후 내 변경 유지 시 저장 형식 유지", "keepformat", original),
        ("⑨ 형식만 다른 내 변경 유지 시 실제 디스크 교체", "keepformat_same_text", original),
        ("⑩ 미저장 문서 삭제→재생성 시 Missing 해제·충돌 해결·저장", "dirty_delete_recreate", original),
        ("⑪ 읽기 화면 블록·표 셀 편집 저장", "block", BLOCK_ORIGINAL),
        ("⑫ 읽기 화면 더블클릭·편집 버튼·단축키", "edit_entry", BLOCK_ORIGINAL),
    ]
    if os.name == "nt":
        cases.append(("⑥ 공유 위반 복구", "locked", original))
    passed = 0
    with temporary_workspace("mdv-p03-") as temp:
        for name, *args in cases:
            try:
                ok, info = run_case(temp, name, *args)
            except (OSError, RuntimeError) as e:
                ok, info = False, str(e)
            print("PASS" if ok else "FAIL", name, info, flush=True)
            passed += bool(ok)
    print(f"\n결과: {passed}/{len(cases)} 통과")
    return int(passed != len(cases))


if __name__ == "__main__":
    sys.exit(main())
