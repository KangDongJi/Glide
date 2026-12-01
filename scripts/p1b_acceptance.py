"""P1b 수용 기준 자동 시험 (SPEC §10 P1b, macOS 디버그 빌드).

앱을 MDV_SELFTEST 모드로 실행하고, 파일을 외부에서 바꾼 뒤 앱이 기록한 보고서로 판정한다.
  ① 보던 문단 앞에 20줄 삽입  → 같은 문단이 최상단에 유지
  ② 보던 블록 삭제           → 다음 블록이 최상단
  ③ 원자적 교체 저장(rename)  → 최상단 유지
  ④ 연속 쓰기(기본 20초)      → 작성 중 표시, 쓰기가 끝난 뒤 1초 안에 최종본 수렴, 최상단 유지
  ⑤ CP949 / UTF-8 BOM+CRLF / frontmatter 문서 표시

사용법: python3 -I scripts/p1b_acceptance.py [--burst-seconds 120]
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "src-tauri/target/debug/bundle/macos/md-viewer.app"
WS = ROOT / "fixtures/p1b/workspace"
REPORT = Path(tempfile.gettempdir()) / "mdv-p1b-report.json"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}")


def kill_app():
    subprocess.run(["pkill", "-f", "md-viewer.app/Contents/MacOS"], capture_output=True)
    time.sleep(0.8)


def launch(doc: Path):
    kill_app()
    REPORT.unlink(missing_ok=True)
    subprocess.run(["open", "-n", "--env", f"MDV_SELFTEST={REPORT}", "-a", str(APP), str(doc)], check=True)


def read_report():
    try:
        return json.loads(REPORT.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def wait_report(pred, timeout=10.0):
    end = time.time() + timeout
    while time.time() < end:
        r = read_report()
        if r is not None and pred(r):
            return r
        time.sleep(0.05)
    return read_report()


def paragraphs(n_from, n_to):
    return "".join(
        f"문단 {i} 내용입니다. 스크롤 앵커 시험용 긴 문장을 여러 번 반복합니다. " * 3 + "\n\n"
        for i in range(n_from, n_to + 1)
    )


def anchor_doc():
    return "# 앵커 시험 문서\n\n" + paragraphs(1, 120)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--burst-seconds", type=float, default=20.0)
    args = ap.parse_args()

    WS.mkdir(parents=True, exist_ok=True)
    doc = WS / "anchor.md"
    doc.write_text(anchor_doc(), encoding="utf-8")

    launch(doc)
    r = wait_report(lambda r: r.get("phase") == "ready", 15)
    if not r or not r.get("top"):
        check("준비", False, f"보고서 없음: {r}")
        return finish()
    ref = r["top"]["text"]
    check("준비: 60번째 문단을 최상단에", "문단 60 " in ref, ref[:20])

    def change_and_wait(n, mutate, label, expect):
        mutate()
        rep = wait_report(lambda r: r.get("changes", 0) >= n, 10)
        top = (rep or {}).get("top") or {}
        check(label, expect in top.get("text", ""), f"최상단: {top.get('text', '')[:24]!r}")
        return rep

    # ① 앞에 20줄 삽입
    def insert_before():
        text = doc.read_text(encoding="utf-8")
        head, rest = text.split("\n\n", 1)
        doc.write_text(head + "\n\n" + "".join(f"삽입된 줄 {i}\n\n" for i in range(20)) + rest, encoding="utf-8")
    change_and_wait(1, insert_before, "① 앞에 20줄 삽입 → 같은 문단 유지", "문단 60 ")

    # ② 보던 블록 삭제
    def delete_anchor():
        text = doc.read_text(encoding="utf-8")
        block = "문단 60 내용입니다." + text.split("문단 60 내용입니다.", 1)[1].split("\n\n", 1)[0] + "\n\n"
        doc.write_text(text.replace(block, "", 1), encoding="utf-8")
    change_and_wait(2, delete_anchor, "② 보던 블록 삭제 → 다음 블록", "문단 61 ")

    # ③ 원자적 교체 (임시 파일 + rename, 편집기 저장 방식)
    def atomic_replace():
        text = doc.read_text(encoding="utf-8") + "끝에 추가된 문단\n"
        tmp = doc.with_name(".anchor.md.tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, doc)
    change_and_wait(3, atomic_replace, "③ 원자적 교체 → 유지", "문단 61 ")

    # ④ 연속 쓰기
    before = read_report().get("changes", 0)
    saw_writing = False
    end = time.time() + args.burst_seconds
    i = 0
    with open(doc, "a", encoding="utf-8") as f:
        while time.time() < end:
            f.write(f"\n스트리밍 줄 {i} — 에이전트가 쓰는 중\n")
            f.flush()
            i += 1
            time.sleep(0.1)
            r = read_report() or {}
            saw_writing = saw_writing or bool(r.get("writing"))
    stop = time.time()
    final_marker = i - 1
    # 최종본 수렴: 마지막 줄이 반영된 변경 보고서가 1초 안에 와야 한다 → 앱이 읽은 최신 줄 수로 판정
    final_line = f"스트리밍 줄 {final_marker} — 에이전트가 쓰는 중"
    converged_at = None
    while time.time() - stop < 3:
        r = read_report() or {}
        if r.get("changes", 0) > before and (r.get("tail") or "").endswith(final_line):
            converged_at = time.time()
            break
        time.sleep(0.02)
    r = read_report() or {}
    check("④ 연속 쓰기 중 '작성 중' 표시", saw_writing)
    latency = (converged_at - stop) if converged_at else None
    check("④ 쓰기 종료 후 1초 안에 최종본 수렴", latency is not None and latency <= 1.0,
          f"{latency:.2f}s" if latency is not None else f"미수렴 (마지막 tail={r.get('tail')!r})")
    check("④ 연속 쓰기 후에도 최상단 유지", "문단 61 " in ((r.get("top") or {}).get("text", "")),
          ((r.get("top") or {}).get("text", ""))[:24])
    time.sleep(2.5)
    r = read_report() or {}
    check("④ 쓰기 종료 2초 후 '작성 중' 해제", r.get("writingAfter") is False or not r.get("writing"))

    # ⑤ 인코딩·frontmatter
    enc_cases = {
        "cp949.md": ("# 한글 CP949 문서\r\n\r\n똠방각하 펲시콜라\r\n".encode("cp949"), "CP949", "CRLF"),
        "bom-crlf.md": (b"\xef\xbb\xbf" + "# BOM 문서\r\n\r\n본문\r\n".encode(), "UTF-8", "CRLF"),
        "front.md": ("---\ntitle: 설계서\nstatus: review\ntags: [api, db]\n---\n\n# 본문\n".encode(), "UTF-8", "LF"),
    }
    for name, (data, enc, eol) in enc_cases.items():
        p = WS / name
        p.write_bytes(data)
        launch(p)
        rep = wait_report(lambda r: "textInfo" in r, 15) or {}
        ti = rep.get("textInfo") or {}
        detail = f"{ti.get('encoding')} {('BOM ' if ti.get('bom') else '')}{ti.get('eol')}"
        ok = ti.get("encoding") == enc and ti.get("eol") == eol and rep.get("documentTitle", "").startswith(name)
        if name == "bom-crlf.md":
            ok = ok and ti.get("bom") is True
        if name == "front.md":
            ok = ok and rep.get("frontmatterTable") == ["title", "status", "tags"]
            detail += f" fm={rep.get('frontmatterTable')}"
        check(f"⑤ {name} 표시", ok, detail)

    kill_app()
    finish()


def finish():
    failed = [r for r in results if not r[1]]
    print(f"\n결과: {len(results) - len(failed)}/{len(results)} 통과")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
