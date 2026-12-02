"""P5 확장 수용 시험 (SPEC §10 P5 ①~④, macOS 디버그 빌드).

검증 항목:
  ① 1,000문서·총 100MB 성능: 초기 인덱스 구축+검색 < 10초, 변경 증분 반영 < 1초,
     구축·검색 중 UI 응답 유지(rAF 틱 유지), 검색·깨진 링크 검사 취소 가능
  ② 깨진 링크 검사(없는 파일·없는 앵커 `#h-…`·루트 밖 링크·심볼릭 탈출) +
     백링크 표시·클릭 이동 + 파일 이름 변경 시 기대 목록 증분 갱신
  ③ Git HEAD 변경 표시(기본안):
     - Git 저장소: 추가·수정·삭제 블록 우측 여백 표시(P3a 좌측 하이라이트와 색·위치 분리), 미추적 파일 "새 파일"
     - 비저장소: 기능 조용히 숨김
  ④ 단일 HTML 내보내기:
     - 앱 종료 후 오프라인 단독 파일 검증: 로컬 PNG data URI, 정화 Mermaid SVG, KaTeX HTML+CSS/woff2 폰트, 라이트 테마
     - `<script>`, `mdlocal`, grant 토큰, 절대 경로, 이벤트 핸들러, 외부 자원 참조 0건
"""
import atexit
import base64
import json
import os
import re
import signal
import struct
import subprocess
import sys
import tempfile
import time
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_BIN = ROOT / (
    "src-tauri/target/debug/md-viewer.exe"
    if os.name == "nt"
    else "src-tauri/target/debug/bundle/macos/md-viewer.app/Contents/MacOS/md-viewer"
)
REPORT = Path(tempfile.gettempdir()) / f"mdv-p5-report-{os.getpid()}.json"

results = []
_proc = None


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def stop_app():
    """이 시험이 직접 띄운 프로세스 PID만 종료한다 (pkill 금지)."""
    global _proc
    if _proc is not None:
        if _proc.poll() is None:
            try:
                _proc.send_signal(signal.SIGTERM)
                _proc.wait(3)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    _proc.kill()
                    _proc.wait(2)
                except OSError:
                    pass
        _proc = None


atexit.register(stop_app)


def launch(cli_args, data_dir: Path):
    global _proc
    stop_app()
    REPORT.unlink(missing_ok=True)
    env = dict(os.environ, MDV_SELFTEST=str(REPORT), MDV_SELFTEST_DATA=str(data_dir))
    _proc = subprocess.Popen(
        [str(APP_BIN), *cli_args],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def read_report():
    try:
        return json.loads(REPORT.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def wait_report(pred, timeout=30.0):
    end = time.time() + timeout
    while time.time() < end:
        r = read_report()
        if r is not None and pred(r):
            return r
        time.sleep(0.04)
    return read_report()


def make_tiny_png() -> bytes:
    """외부 의존성 없이 유효한 2×2 RGBA PNG 바이트를 생성한다."""
    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", 2, 2, 8, 6, 0, 0, 0)
    raw = b"\x00" + (b"\x45\x45\xcf\xff" * 2) + b"\x00" + (b"\x22\x96\x6a\xff" * 2)
    idat = zlib.compress(raw)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def git_run(cwd: Path, *args: str):
    env = dict(
        os.environ,
        GIT_AUTHOR_NAME="P5 Tester",
        GIT_AUTHOR_EMAIL="p5@example.com",
        GIT_COMMITTER_NAME="P5 Tester",
        GIT_COMMITTER_EMAIL="p5@example.com",
    )
    subprocess.run(["git", *args], cwd=cwd, env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def generate_1000_docs_100mb(ws: Path) -> tuple[int, int]:
    """1,000문서·총 ~100MB 시험용 워크스페이스를 생성한다."""
    # 문서당 약 105KB (총 ~105MB > 100MB)
    para = (
        "아키텍처 설계서 본문: 멱등성(idempotency) 키 저장소, 분산 트랜잭션 outbox 패턴, "
        "스트리밍 감시와 스크롤 앵커 유지 검증 문단입니다. "
        "Performance benchmark line for full-text inverted index and link graph verification.\n"
    )
    body_block = para * 480  # ~105 KB
    total_bytes = 0

    entry = ws / "p5-perf.md"
    entry_text = "# 성능 시험 진입 문서\n\n## 개요\n\n[문서 0001](sub0/doc-0001.md#h-문서-1)\n\n" + body_block
    entry.write_text(entry_text, encoding="utf-8")
    total_bytes += entry.stat().st_size

    for g in range(10):
        (ws / f"sub{g}").mkdir(exist_ok=True)

    for i in range(1, 1000):
        sub = ws / f"sub{i % 10}"
        p = sub / f"doc-{i:04d}.md"
        extra = "\nP5_PERF_TARGET_999 마지막 문서 고유 검색어\n" if i == 999 else ""
        next_i = (i + 1) if i < 999 else 1
        txt = (
            f"# 문서 {i}\n\n"
            f"## 섹션 {i}\n\n"
            f"[다음 문서](../sub{next_i % 10}/doc-{next_i:04d}.md#h-문서-{next_i})\n"
            f"{extra}\n"
            f"{body_block}"
        )
        p.write_text(txt, encoding="utf-8")
        total_bytes += p.stat().st_size

    return 1000, total_bytes


def main():
    with tempfile.TemporaryDirectory(prefix="mdv-p5-") as tmp:
        root = Path(tmp).resolve()
        data_dir = root / "data"

        # =====================================================================
        # ① 1,000문서·100MB 성능 + 증분 갱신 + UI 응답성 + 취소 시험
        # =====================================================================
        perf_ws = root / "perf-ws"
        perf_ws.mkdir()
        doc_count, total_bytes = generate_1000_docs_100mb(perf_ws)
        total_mb = total_bytes / (1024 * 1024)
        print(f"[준비] 성능 시험 집합 생성 완료: {doc_count}개 문서, {total_mb:.1f} MiB", flush=True)

        launch(["--root", str(perf_ws), str(perf_ws / "p5-perf.md")], data_dir)
        r_perf = wait_report(lambda x: x.get("phase") == "p5-perf-ready", 45.0) or {}
        if r_perf.get("phase") != "p5-perf-ready":
            check("① 1,000문서·100MB 인덱스 구축·검색 성능 및 취소", False, f"시간 초과: {r_perf}")
        else:
            build_ms = r_perf.get("buildSearchMs", 999999)
            ui_ticks = r_perf.get("uiTicks", 0)
            max_gap = r_perf.get("maxUiGapMs", 999999)
            raf_ticks = r_perf.get("rafTicks", 0)
            hit_rels = r_perf.get("hitRels") or []
            cancel_hits = r_perf.get("cancelSearchHits", -1)

            # 증분 갱신 측정: doc-0500.md에 새 토큰 + p5-perf.md 링크 추가
            t_mod = time.time()
            target_500 = perf_ws / "sub0" / "doc-0500.md"
            old_500 = target_500.read_text(encoding="utf-8")
            target_500.write_text(
                "# 문서 500\n\nP5_INC_TOKEN_999\n\n[진입문서](/p5-perf.md#h-개요)\n\n" + old_500,
                encoding="utf-8",
            )
            r_inc = wait_report(lambda x: x.get("phase") == "p5-perf-incremental", 15.0) or {}
            inc_wall_ms = round((r_inc.get("ts", time.time()) - t_mod) * 1000) if r_inc.get("phase") == "p5-perf-incremental" else 999999
            inc_search_ms = r_inc.get("incSearchMs", 999999)

            perf_ok = (
                total_mb >= 100.0
                and build_ms < 10000
                and inc_wall_ms < 1000
                and ui_ticks >= 5
                and max_gap < 250
                and r_perf.get("hitCount") == 1
                and any("doc-0999.md" in rel for rel in hit_rels)
                and cancel_hits == 0
                and r_inc.get("incHitCount") == 1
                and r_inc.get("backlinkFrom500") is True
                and len(r_perf.get("cspViolations") or []) == 0
            )
            check(
                "① 1,000문서·100MB 초기 구축(<10s)·증분 반영(<1s)·UI 응답·취소",
                perf_ok,
                f"size={total_mb:.1f}MiB build+search={build_ms}ms incWall={inc_wall_ms}ms incSearch={inc_search_ms}ms uiTicks={ui_ticks} maxUiGap={max_gap}ms rafTicks={raf_ticks}",
            )
        stop_app()

        # =====================================================================
        # ② 깨진 링크(없는 파일·없는 앵커·루트 밖) + 백링크 + 이동 + 이름 변경
        # =====================================================================
        links_outer = root / "links-outer"
        links_ws = links_outer / "ws"
        (links_ws / "docs").mkdir(parents=True)
        (links_outer / "outside-secret.md").write_text("# 루트 밖 비밀 문서\n", encoding="utf-8")

        (links_ws / "docs" / "a.md").write_text(
            "\n".join([
                "# 문서 A",
                "",
                "[정상 링크](p5-links-b.md#h-목표-섹션)",
                "[루트 기준 링크](/c.md#h-개요)",
                "[없는 파일](missing-file.md)",
                "[없는 앵커](p5-links-b.md#h-없는-앵커)",
                "[내부 없는 앵커](#h-내부-없는-앵커)",
                "[루트 밖 상대](../../outside-secret.md)",
                "[외부 링크](https://example.com)",
                "[심볼릭 탈출](escape-link.md)",
            ]) + "\n",
            encoding="utf-8",
        )
        (links_ws / "docs" / "p5-links-b.md").write_text(
            "# 문서 B\n\n## 목표 섹션\n\n[C 문서로](/c.md#h-개요)\n",
            encoding="utf-8",
        )
        (links_ws / "c.md").write_text("# 문서 C\n\n## 개요\n", encoding="utf-8")
        if os.name != "nt":
            os.symlink(links_outer / "outside-secret.md", links_ws / "docs" / "escape-link.md")

        launch(["--root", str(links_ws), str(links_ws / "docs" / "p5-links-b.md")], data_dir)
        r_lk = wait_report(lambda x: x.get("phase") == "p5-links-ready", 25.0) or {}
        if r_lk.get("phase") != "p5-links-ready":
            check("② 깨진 링크·백링크·줄 이동·이름 변경 갱신", False, f"시간 초과: {r_lk}")
        else:
            broken_init = r_lk.get("brokenInit") or []
            b_backlinks = r_lk.get("bBacklinksInit") or []
            c_before = [x["sourceRel"] for x in (r_lk.get("cBacklinksBefore") or [])]

            # 기대 깨진 링크 5건 (missingFile 1, missingAnchor 2, outsideRoot 2)
            reasons = {(x["sourceRel"], x["line"], x["reason"]) for x in broken_init}
            expected_init = {
                ("docs/a.md", 5, "missingFile"),
                ("docs/a.md", 6, "missingAnchor"),
                ("docs/a.md", 7, "missingAnchor"),
                ("docs/a.md", 8, "outsideRoot"),
            }
            if os.name != "nt":
                expected_init.add(("docs/a.md", 10, "outsideRoot"))

            # 파일 이름 변경: p5-links-b.md → p5-links-b-renamed.md
            os.rename(links_ws / "docs" / "p5-links-b.md", links_ws / "docs" / "p5-links-b-renamed.md")
            r_ren = wait_report(lambda x: x.get("phase") == "p5-links-renamed", 15.0) or {}
            c_after = [x["sourceRel"] for x in (r_ren.get("cBacklinksAfter") or [])]
            broken_after = {(x["sourceRel"], x["line"], x["reason"]) for x in (r_ren.get("brokenAfter") or [])}

            links_ok = (
                reasons == expected_init
                and len(b_backlinks) == 2
                and all(x["sourceRel"] == "docs/a.md" for x in b_backlinks)
                and r_lk.get("jumpedDoc") == "docs/a.md"
                and r_lk.get("arrivedCount") == 1
                and c_before == ["docs/a.md", "docs/p5-links-b.md"]
                and c_after == ["docs/a.md", "docs/p5-links-b-renamed.md"]
                and ("docs/a.md", 3, "missingFile") in broken_after
                and len(r_lk.get("cspViolations") or []) == 0
            )
            check(
                "② 깨진 링크(파일·앵커·루트 밖)·백링크·클릭 이동·이름 변경 기대 목록 일치",
                links_ok,
                f"initBroken={len(reasons)} jump={r_lk.get('jumpedDoc')} cBefore={c_before} cAfter={c_after}",
            )
        stop_app()

        # =====================================================================
        # ③ Git HEAD 변경 표시 (저장소 vs 비저장소)
        # =====================================================================
        git_ws = root / "git-repo"
        git_ws.mkdir()
        git_run(git_ws, "init", "-q")
        tracked = git_ws / "p5-git-tracked.md"
        tracked.write_text(
            "# Git 시험\n\n첫째 문단 원본\n\n고정 문단\n\n삭제될 문단\n\n유지 문단\n",
            encoding="utf-8",
        )
        git_run(git_ws, "add", "p5-git-tracked.md")
        git_run(git_ws, "commit", "-q", "-m", "initial")

        # 작업 트리 수정(3행), 삭제(7행), 추가(9행) + 미추적 새 파일
        tracked.write_text(
            "# Git 시험\n\n첫째 문단 수정됨\n\n고정 문단\n\n유지 문단\n\n새로 추가된 블록\n",
            encoding="utf-8",
        )
        (git_ws / "p5-git-untracked.md").write_text("# 미추적 새 파일\n\n내용\n", encoding="utf-8")

        launch(["--root", str(git_ws), str(tracked)], data_dir)
        r_git = wait_report(lambda x: x.get("phase") == "p5-git", 25.0) or {}
        stop_app()

        nongit_ws = root / "nongit-ws"
        nongit_ws.mkdir()
        nongit_doc = nongit_ws / "p5-nongit.md"
        nongit_doc.write_text("# 비저장소 문서\n\n일반 폴더입니다.\n", encoding="utf-8")
        launch(["--root", str(nongit_ws), str(nongit_doc)], data_dir)
        r_ng = wait_report(lambda x: x.get("phase") == "p5-nongit", 25.0) or {}
        stop_app()

        t_diff = r_git.get("trackedDiff") or {}
        t_ui = r_git.get("trackedUi") or {}
        u_diff = r_git.get("untrackedDiff") or {}
        u_ui = r_git.get("untrackedUi") or {}
        ng_diff = r_ng.get("nonGitDiff") or {}

        git_ok = (
            t_diff.get("available") is True
            and t_diff.get("status") == "modified"
            and t_ui.get("toolsVisible") is True
            and t_ui.get("gitAddCount", 0) >= 1
            and t_ui.get("gitModCount", 0) >= 1
            and t_ui.get("gitDelCount", 0) >= 1
            and t_ui.get("gitAddColor") != t_ui.get("p3aTipColor")
            and t_ui.get("gitModColor") != t_ui.get("p3aWarnColor")
            and u_diff.get("status") == "untracked"
            and u_ui.get("toolsVisible") is True
            and u_ui.get("pillText") == "Git: 새 파일"
            and ng_diff.get("available") is False
            and r_ng.get("toolsHidden") is True
            and r_ng.get("gitMarkers") == 0
            and len(r_git.get("cspViolations") or []) == 0
            and len(r_ng.get("cspViolations") or []) == 0
        )
        check(
            "③ Git HEAD 변경 표시(추가·수정·삭제 여백·P3a 색 분리·새 파일) 및 비저장소 조용히 숨김",
            git_ok,
            f"trackedUi={t_ui} untracked={u_ui} nonGitHidden={r_ng.get('toolsHidden')}",
        )

        # =====================================================================
        # ④ 단일 HTML 내보내기 (앱 종료·오프라인 단독 검증)
        # =====================================================================
        exp_outer = root / "exp-outer"
        exp_ws = exp_outer / "ws"
        (exp_ws / "images").mkdir(parents=True)
        png_bytes = make_tiny_png()
        png_b64 = base64.b64encode(png_bytes).decode("ascii")
        outside_bytes = make_tiny_png() + b"OUTSIDE_SECRET_SENTINEL"
        outside_b64 = base64.b64encode(outside_bytes).decode("ascii")
        (exp_ws / "images" / "sample.png").write_bytes(png_bytes)
        (exp_outer / "outside-secret.png").write_bytes(outside_bytes)

        exp_doc = exp_ws / "p5-export.md"
        exp_doc.write_text(
            """---
title: 단일 HTML 내보내기 시험
status: approved
---

# 단일 HTML 내보내기 시험

![샘플 이미지](images/sample.png)

![루트 밖 이미지](../outside-secret.png)

<script>alert("xss")</script>
<img src="x" onerror="alert(1)">
[위험 링크](javascript:alert(1))

인라인 수식 $E = mc^2$ 와 블록 수식:

$$
\\int_0^1 x^2\\,dx = \\frac{1}{3}
$$

```mermaid
graph LR
  A[시작] --> B[오프라인완료]
```

```rust
fn main() {
    let ok = true;
    println!("{}", ok);
}
```
""",
            encoding="utf-8",
        )

        launch(["--root", str(exp_ws), str(exp_doc)], data_dir)
        r_exp = wait_report(lambda x: x.get("phase") == "p5-export", 30.0) or {}
        # 앱을 완전히 종료한 상태에서 단독 HTML 파일 오프라인 검증 (SPEC §10 P5 ④)
        stop_app()

        html = r_exp.get("html") or ""
        out_html = root / "exported-offline.html"
        out_html.write_text(html, encoding="utf-8")
        offline_text = out_html.read_text(encoding="utf-8")
        lower = offline_text.lower()
        grant = r_exp.get("grant") or ""

        has_script = "<script" in lower
        has_mdlocal = "mdlocal" in lower
        has_grant = bool(grant) and (grant in offline_text)
        has_abs_path = (str(exp_ws) in offline_text) or (str(root) in offline_text)
        has_handler = bool(re.search(r"\bon[a-z]+\s*=", lower))
        has_js_url = "javascript:" in lower
        has_ext_resource = bool(re.search(r"""(?:src|url)\s*[=(]\s*["']?https?://""", lower))
        has_rel_font = "url(fonts/" in lower

        has_png_data_uri = f"data:image/png;base64,{png_b64}" in offline_text
        has_outside_secret = outside_b64 in offline_text
        png_uri_count = offline_text.count("data:image/png;base64,")
        has_missing_placeholder = "img-missing" in offline_text
        has_mermaid_svg = "<svg" in lower and "오프라인완료" in offline_text
        has_katex = "katex" in offline_text and "data:font/woff2;base64," in offline_text
        has_light_theme = "color-scheme:light" in lower
        has_csp_meta = "default-src 'none'" in lower

        export_ok = (
            r_exp.get("phase") == "p5-export"
            and r_exp.get("embeddedImages") == 1
            and png_uri_count == 1
            and has_png_data_uri
            and not has_outside_secret
            and has_missing_placeholder
            and has_mermaid_svg
            and has_katex
            and has_light_theme
            and has_csp_meta
            and not has_script
            and not has_mdlocal
            and not has_grant
            and not has_abs_path
            and not has_handler
            and not has_js_url
            and not has_ext_resource
            and not has_rel_font
            and len(r_exp.get("cspViolations") or []) == 0
        )
        check(
            "④ 단일 HTML 내보내기(오프라인 단독·이미지 data URI·Mermaid SVG·KaTeX+폰트·라이트·보안 누출 0건)",
            export_ok,
            f"bytes={len(offline_text)} img={r_exp.get('embeddedImages')} skip={r_exp.get('skippedImages')} "
            f"png={has_png_data_uri} svg={has_mermaid_svg} katex={has_katex} "
            f"leaks={{script:{has_script},mdlocal:{has_mdlocal},grant:{has_grant},abs:{has_abs_path},on:{has_handler},ext:{has_ext_resource}}}",
        )

        REPORT.unlink(missing_ok=True)

    failed = [r for r in results if not r[1]]
    print(f"\n결과: {len(results) - len(failed)}/{len(results)} 통과")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
