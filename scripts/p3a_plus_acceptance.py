"""P3a+ 읽기 화면 다듬기·결함 수정 수용 시험 (SPEC §10 P3a+ ①~⑧, macOS 디버그 빌드).

검증 항목:
  ① 숨김 폴더: `.claude/`·`.github/`·`.cursor/` 기본 표시, 숨김 토글 시 `.secret/` 표시, `.git/`은 항상 제외,
     `.claude/` 안 열린 문서의 외부 변경 실시간 반영
  ② 상대 `.md` 링크 `#fragment` 유지 후 대상 한글 제목으로 스크롤·강조
  ③ CLI `--root <dir>`: `--root <dir> <file>`에서 루트가 `<dir>`로 설정되고, `--root <dir>` 단독 시 폴더만 열리고 문서로 오인되지 않음
  ④ 목차·앵커 이동 후 도착 제목 강조 및 목차 현재 제목 표시(한글 제목 포함)
  ⑤ Mermaid 확대는 Ctrl/Cmd+휠일 때만(일반 휠 통과), KaTeX·Mermaid 원문 보기는 요청 시에만
  ⑥ 본문 폭 3단계(640/780/1080px) 화면·인쇄 동일 규칙 적용 및 설정 유지
  ⑦ 라이트·다크 테마 변수(셸/문서 층 분리), CSS `:root` 밖 하드코딩 색 0건
  ⑧ 아이콘 버튼 누름 영역 24×24 이상, 모든 아이콘 버튼에 aria-label·SVG 아이콘·메뉴/단축키 경로, 상태 바·읽기|편집 유지
"""
import json
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "src-tauri/target/debug/bundle/macos/md-viewer.app"
REPORT = Path(tempfile.gettempdir()) / "mdv-p3a-plus-report.json"

results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def kill_app():
    subprocess.run(["pkill", "-f", "md-viewer.app/Contents/MacOS"], capture_output=True)
    time.sleep(0.7)


def launch_args(cli_args):
    kill_app()
    REPORT.unlink(missing_ok=True)
    cmd = ["open", "-n", "--env", f"MDV_SELFTEST={REPORT}", "-a", str(APP), "--args", *cli_args]
    subprocess.run(cmd, check=True)


def launch_doc(doc: Path):
    kill_app()
    REPORT.unlink(missing_ok=True)
    subprocess.run(["open", "-n", "--env", f"MDV_SELFTEST={REPORT}", "-a", str(APP), str(doc)], check=True)


def read_report():
    try:
        return json.loads(REPORT.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return None


def wait_report(pred, timeout=20.0):
    end = time.time() + timeout
    while time.time() < end:
        r = read_report()
        if r is not None and pred(r):
            return r
        time.sleep(0.05)
    return read_report()


def audit_css_hardcoded_colors(css_path: Path):
    """`:root` 변수 정의 블록을 제외한 CSS 본문에서 하드코딩 색(#hex, rgb/rgba/hsl)을 검사한다."""
    text = css_path.read_text(encoding="utf-8")
    # 주석 제거
    no_comments = re.sub(r"/\*[\s\S]*?\*/", "", text)
    # :root { ... } 및 :root:not(...) / :root[...] { ... } 블록 제거
    stripped = re.sub(r":root[^{]*\{[^{}]*\}", "", no_comments)
    color_hits = re.findall(r"(?:#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\()", stripped)
    has_print_doc_width = bool(re.search(r"@media\s+print[\s\S]*?\.doc\{[^}]*--doc-max-w", no_comments))
    return color_hits, has_print_doc_width


def main():
    # --- 0. 정적 CSS 감사 (⑦ 하드코딩 색 0건, ⑥ 인쇄 폭 규칙) ---
    css_path = ROOT / "ui/app.css"
    color_hits, has_print_doc_width = audit_css_hardcoded_colors(css_path)

    with tempfile.TemporaryDirectory(prefix="mdv-p3a-plus-") as tmp:
        ws = Path(tmp).resolve()
        for sub in [".claude/plans", ".github", ".cursor/rules", ".secret", ".git/hooks"]:
            (ws / sub).mkdir(parents=True, exist_ok=True)

        hidden_doc = ws / ".claude/plans/p3a-plus-hidden.md"
        hidden_doc.write_text("# 숨김 폴더 계획서\n\n초기 본문입니다.\n", encoding="utf-8")
        (ws / ".github/contrib.md").write_text("# 기여 안내\n", encoding="utf-8")
        (ws / ".cursor/rules/rule.md").write_text("# 규칙\n", encoding="utf-8")
        (ws / ".secret/priv.md").write_text("# 비공개\n", encoding="utf-8")
        (ws / ".git/hooks/bad.md").write_text("# 깃 내부\n", encoding="utf-8")

        # --- 1. `--root <ws> <hidden_doc>` 실행: ① 숨김 폴더 감시·트리 정책 + ③ CLI --root ---
        launch_args(["--root", str(ws), str(hidden_doc)])
        r_hid = wait_report(lambda x: x.get("phase") == "p3a-plus-hidden-ready", 20.0)
        if not r_hid:
            check("①③ 숨김 폴더·--root 초기 보고서", False, "시간 초과")
        else:
            def_rels = set(r_hid.get("defaultTreeRels") or [])
            all_rels = set(r_hid.get("allTreeRels") or [])
            has_git = lambda rels: any(p == ".git" or p.startswith(".git/") for p in rels)
            tree_policy_ok = (
                ".claude/plans/p3a-plus-hidden.md" in def_rels
                and ".github/contrib.md" in def_rels
                and ".cursor/rules/rule.md" in def_rels
                and ".secret/priv.md" not in def_rels
                and not has_git(def_rels)
                and ".secret/priv.md" in all_rels
                and not has_git(all_rels)
            )
            # 열린 숨김 폴더 문서 외부 수정 → 감시 반영 확인
            hidden_doc.write_text("# 숨김 폴더 계획서\n\n외부에서 수정된 최신 문단입니다.\n", encoding="utf-8")
            r_chg = wait_report(lambda x: x.get("phase") == "change" and x.get("changes", 0) >= 1, 10.0) or {}
            watch_ok = r_chg.get("changes", 0) >= 1 and "외부에서 수정된 최신 문단입니다." in (r_chg.get("tail") or "")
            check(
                "① 숨김 폴더 트리 정책(.claude/.github/.cursor 기본, 토글, .git 제외) 및 열린 문서 외부 변경 감시",
                tree_policy_ok and watch_ok,
                f"treeOk={tree_policy_ok} watchOk={watch_ok} def={sorted(def_rels)} all={sorted(all_rels)} tail={r_chg.get('tail')!r}",
            )

            root_with_file_ok = r_hid.get("docRel") == ".claude/plans/p3a-plus-hidden.md" and r_hid.get("rootName") == ws.name

            # --- 2. `--root <ws>` 단독 실행: 폴더로 열리고 문서로 열리지 않음 ---
            launch_args(["--root", str(ws)])
            r_dir = wait_report(lambda x: x.get("phase") == "folder", 15.0) or {}
            root_only_ok = (
                r_dir.get("phase") == "folder"
                and r_dir.get("rootName") == ws.name
                and r_dir.get("hasDoc") is False
                and r_dir.get("status") == ""
            )
            check(
                "③ CLI --root <dir> 루트 적용 및 <dir> 문서 오인 방지",
                root_with_file_ok and root_only_ok,
                f"withFile={root_with_file_ok}({r_hid.get('docRel')}) rootOnly={root_only_ok}({r_dir.get('rootName')})",
            )

        # --- 3. 읽기 화면 다듬기 + 상대 링크 #fragment ---
        padding = "\n\n".join(f"본문 채우기 문단 {i}번입니다. 읽기 화면과 스크롤 동작을 검증합니다." for i in range(1, 32))
        target_doc = ws / "p3a-plus-target.md"
        target_doc.write_text(
            f"# 대상 문서 시작\n\n{padding}\n\n## 도착 목표 제목\n\n도착한 절의 본문입니다.\n\n{padding}\n",
            encoding="utf-8",
        )
        ui_doc = ws / "p3a-plus-ui.md"
        ui_doc.write_text(
            f"""# 시작 제목

[대상 문서 한글 절로 이동](p3a-plus-target.md#h-도착-목표-제목)

## 다이어그램과 수식

```mermaid
graph LR
  A[입력] --> B[출력]
```

$$
\\int_0^1 x^2 dx = \\frac{{1}}{{3}}
$$

{padding}

## 끝 한국어 제목

마지막 절입니다.
""",
            encoding="utf-8",
        )
        launch_doc(ui_doc)
        r_ui = wait_report(lambda x: x.get("phase") == "p3a-plus-ui", 25.0)
        if not r_ui:
            check("②④⑤⑥⑦⑧ 읽기 화면·링크 프래그먼트 보고서", False, "시간 초과")
        else:
            fn = r_ui.get("fragmentNav") or {}
            check(
                "② 상대 .md 링크 #fragment 유지 후 대상 한글 제목 스크롤·강조",
                fn.get("docName") == "p3a-plus-target.md"
                and fn.get("targetFound") is True
                and (fn.get("scrollTop") or 0) > 100
                and fn.get("relTop") is not None and -20 <= fn.get("relTop") <= 160
                and fn.get("arrivedClass") is True
                and fn.get("tocActiveText") == "도착 목표 제목",
                str(fn),
            )

            toc = r_ui.get("toc") or {}
            check(
                "④ 목차 클릭 도착 제목 강조·현재 제목 목차 표시 (한글 제목 포함)",
                toc.get("headingArrived") is True
                and toc.get("tocActiveText") == "끝 한국어 제목"
                and toc.get("tocActiveAria") == "location",
                str(toc),
            )

            wh = r_ui.get("wheel") or {}
            raw = r_ui.get("rawOnReq") or {}
            check(
                "⑤ Mermaid Ctrl/Cmd+휠 확대 분리 및 KaTeX·Mermaid 원문 요청 시에만 표시",
                wh.get("wheelNormalPrevented") is False
                and wh.get("wheelNormalZoomSame") is True
                and wh.get("wheelCtrlPrevented") is True
                and wh.get("wheelCtrlZoomed") is True
                and raw.get("mermaidSrcHiddenInit") is True
                and raw.get("mermaidSrcShownOnReq") is True
                and raw.get("katexSrcHiddenInit") is True
                and raw.get("katexSrcShownOnReq") is True
                and raw.get("katexRestored") is True,
                f"wheel={wh} raw={raw}",
            )

            w = r_ui.get("widths") or {}
            check(
                "⑥ 본문 폭 3단계(640/780/1080px) 화면·인쇄 동일 규칙 및 기기별 저장",
                w.get("narrow", {}).get("maxWidth") == "640px"
                and w.get("narrow", {}).get("saved") == "narrow"
                and w.get("normal", {}).get("maxWidth") == "780px"
                and w.get("normal", {}).get("saved") == "normal"
                and w.get("wide", {}).get("maxWidth") == "1080px"
                and w.get("wide", {}).get("saved") == "wide"
                and has_print_doc_width,
                f"widths={w} printRule={has_print_doc_width}",
            )

            ly = r_ui.get("layers") or {}
            ll = ly.get("lightLayers") or {}
            dl = ly.get("darkLayers") or {}
            check(
                "⑦ 라이트·다크 테마 변수(셸/문서 층 분리) 및 하드코딩 색 0건",
                len(color_hits) == 0
                and bool(ll.get("shell")) and bool(ll.get("doc")) and ll.get("shell") != ll.get("doc")
                and bool(dl.get("shell")) and bool(dl.get("doc")) and dl.get("shell") != dl.get("doc")
                and ll.get("doc") != dl.get("doc"),
                f"hardcoded={len(color_hits)} light={ll} dark={dl}",
            )

            ui = r_ui.get("ui") or {}
            csp = r_ui.get("cspViolations") or []
            check(
                "⑧ 아이콘 버튼 24×24 이상·aria-label·SVG만·메뉴 경로·상태바/읽기|편집 유지·CSP 0건",
                (ui.get("checkedIconBtns") or 0) >= 10
                and len(ui.get("badHit") or []) == 0
                and len(ui.get("nonSvgIconBtns") or []) == 0
                and (ui.get("menuCount") or 0) >= 10
                and ui.get("hasStatusbar") is True
                and ui.get("hasReadEditSeg") is True
                and len(csp) == 0,
                f"checked={ui.get('checkedIconBtns')} badHit={ui.get('badHit')} nonSvg={ui.get('nonSvgIconBtns')} menu={ui.get('menuCount')} csp={len(csp)}",
            )

        kill_app()

    failed = [r for r in results if not r[1]]
    print(f"\n결과: {len(results) - len(failed)}/{len(results)} 통과")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
