"""P05 읽기 화면 보강 수용 시험 (SPEC §10 P05 ①~⑧, macOS·Windows 디버그 빌드).

검증 항목:
  ① 숨김 폴더: `.claude/`·`.github/`·`.cursor/` 기본 표시, 숨김 토글 시 `.secret/` 표시, `.git/`은 항상 제외,
     `.claude/` 안 열린 문서의 외부 변경 실시간 반영
  ② 하위 폴더 간 루트 기준 앵커 링크(`/경로#h-slug`) 유지 후 대상 한글 제목으로 스크롤·강조
  ③ CLI `--root <dir>`: `--root <dir> <file>` 루트 적용, `--root <dir>` 단독 폴더 열기, 루트 밖 파일 PathDenied
  ④ 목차·앵커 이동 후 도착 제목 강조 및 목차 현재 제목 표시(한글 제목 포함)
  ⑤ Mermaid 확대는 Ctrl/Cmd+휠일 때만(일반 휠 통과), KaTeX·Mermaid 원문 보기는 요청 시에만
  ⑥ 본문 폭 4단계(640/780/1080/1360px) 화면·인쇄 동일 규칙 적용 및 설정 유지
  ⑦ 라이트·다크 테마 변수(셸/문서 층 분리), `ui/app.css` `:root` 밖 하드코딩 색 0건
  ⑧ 아이콘 버튼 누름 영역 24×24 이상, aria-label·SVG·메뉴/단축키 경로, 상태 바·읽기|편집 유지
  ⑨ 새 루트 초기 스캔 중 1회 외부 변경 미유실
"""
from __future__ import annotations

import os
from pathlib import Path
import re
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import AcceptanceRunner, ROOT, temporary_workspace


def audit_css_hardcoded_colors(css_path: Path):
    """`:root` 변수 정의 블록을 제외한 CSS 본문에서 하드코딩 색(#hex, rgb/rgba/hsl)을 검사한다."""
    text = css_path.read_text(encoding="utf-8")
    no_comments = re.sub(r"/\*[\s\S]*?\*/", "", text)
    stripped = re.sub(r":root[^{]*\{[^{}]*\}", "", no_comments)
    color_hits = re.findall(r"(?:#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\()", stripped)
    has_print_doc_width = bool(re.search(r"@media\s+print[\s\S]*?\.doc\{[^}]*--doc-max-w", no_comments))
    return color_hits, has_print_doc_width


def main():
    runner = AcceptanceRunner("p05")

    # --- 0. 정적 CSS 감사 (⑦ 하드코딩 색 0건, ⑥ 인쇄 폭 규칙) ---
    color_hits, has_print_doc_width = audit_css_hardcoded_colors(ROOT / "ui/app.css")

    with temporary_workspace("mdv-p05-", on_exit=runner.stop_app) as ws:
        for sub in [".claude/plans", ".github", ".cursor/rules", ".secret", ".git/hooks"]:
            (ws / sub).mkdir(parents=True, exist_ok=True)

        hidden_doc = ws / ".claude/plans/p3a-plus-hidden.md"
        hidden_doc.write_text("# 숨김 폴더 계획서\n\n초기 본문입니다.\n", encoding="utf-8")
        (ws / ".github/contrib.md").write_text("# 기여 안내\n", encoding="utf-8")
        (ws / ".cursor/rules/rule.md").write_text("# 규칙\n", encoding="utf-8")
        (ws / ".secret/priv.md").write_text("# 비공개\n", encoding="utf-8")
        (ws / ".git/hooks/bad.md").write_text("# 깃 내부\n", encoding="utf-8")

        # --- 1. `--root <ws> <hidden_doc>`: ① 숨김 폴더 감시·트리 정책 + ③ CLI --root ---
        runner.launch(["--root", ws, hidden_doc])
        r_hid = runner.wait_report(lambda x: x.get("phase") == "p3a-plus-hidden-ready", timeout=20.0)
        if not r_hid:
            runner.check("①③ 숨김 폴더·--root 초기 보고서", False, "시간 초과")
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
            hidden_doc.write_text("# 숨김 폴더 계획서\n\n외부에서 수정된 최신 문단입니다.\n", encoding="utf-8")
            r_chg = runner.wait_report(lambda x: x.get("phase") == "change" and x.get("changes", 0) >= 1, timeout=10.0) or {}
            watch_ok = r_chg.get("changes", 0) >= 1 and "외부에서 수정된 최신 문단입니다." in (r_chg.get("tail") or "")
            runner.check(
                "① 숨김 폴더 트리 정책(.claude/.github/.cursor 기본, 토글, .git 제외) 및 열린 문서 외부 변경 감시",
                tree_policy_ok and watch_ok,
                f"treeOk={tree_policy_ok} watchOk={watch_ok} def={sorted(def_rels)} all={sorted(all_rels)} tail={r_chg.get('tail')!r}",
            )

            root_with_file_ok = r_hid.get("docRel") == ".claude/plans/p3a-plus-hidden.md" and r_hid.get("rootName") == ws.name

            # --- 2. `--root <ws>` 단독 실행 ---
            runner.launch(["--root", ws])
            r_dir = runner.wait_report(lambda x: x.get("phase") == "folder", timeout=15.0) or {}
            root_only_ok = (
                r_dir.get("phase") == "folder"
                and r_dir.get("rootName") == ws.name
                and r_dir.get("hasDoc") is False
                and r_dir.get("status") == ""
            )
            # --- 2-b. `--root <ws> <outside_file>`: 루트 밖 파일 PathDenied 거부 ---
            outside_doc = ws.parent / f"mdv-outside-{os.getpid()}.md"
            outside_doc.write_text("# 루트 밖\n", encoding="utf-8")
            try:
                runner.launch(["--root", ws, outside_doc])
                r_out = runner.wait_report(lambda x: x.get("phase") == "open-error", timeout=15.0) or {}
                outside_denied_ok = (
                    r_out.get("phase") == "open-error"
                    and r_out.get("code") == "PathDenied"
                    and r_out.get("hasDoc") is False
                )
            finally:
                outside_doc.unlink(missing_ok=True)
            runner.check(
                "③ CLI --root <dir> 루트 적용·<dir> 문서 오인 방지·루트 밖 파일 PathDenied 거부",
                root_with_file_ok and root_only_ok and outside_denied_ok,
                f"withFile={root_with_file_ok}({r_hid.get('docRel')}) rootOnly={root_only_ok}({r_dir.get('rootName')}) outsideDenied={outside_denied_ok}({r_out.get('code')})",
            )

        # --- 3. 읽기 화면 다듬기 + 하위 폴더 간 루트 기준 앵커 링크 #fragment ---
        padding = "\n\n".join(f"본문 채우기 문단 {i}번입니다. 읽기 화면과 스크롤 동작을 검증합니다." for i in range(1, 32))
        (ws / "sub_a").mkdir(exist_ok=True)
        (ws / "sub_b").mkdir(exist_ok=True)
        target_doc = ws / "sub_b/p3a-plus-target.md"
        target_doc.write_text(
            f"# 대상 문서 시작\n\n{padding}\n\n## 도착 목표 제목\n\n도착한 절의 본문입니다.\n\n{padding}\n",
            encoding="utf-8",
        )
        ui_doc = ws / "sub_a/p3a-plus-ui.md"
        ui_doc.write_text(
            f"""# 시작 제목

[하위 폴더 대상 문서 한글 절로 이동](/sub_b/p3a-plus-target.md#h-도착-목표-제목)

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
        runner.launch(["--root", ws, ui_doc])
        r_ui = runner.wait_report(lambda x: x.get("phase") == "p3a-plus-ui", timeout=25.0)
        if not r_ui:
            runner.check("②④⑤⑥⑦⑧ 읽기 화면·링크 프래그먼트 보고서", False, "시간 초과")
        else:
            fn = r_ui.get("fragmentNav") or {}
            a6 = r_ui.get("a6plus") or {}
            runner.check(
                "② 하위 폴더 간 루트 기준 앵커 링크(/sub_b/...#h-slug) 스크롤·강조 및 복사 형식·편집 미리보기 섹션 복사",
                fn.get("docName") == "p3a-plus-target.md"
                and fn.get("targetFound") is True
                and (fn.get("scrollTop") or 0) > 100
                and fn.get("relTop") is not None and -20 <= fn.get("relTop") <= 160
                and fn.get("arrivedClass") is True
                and fn.get("tocActiveText") == "도착 목표 제목"
                and str(a6.get("copiedAnchor", "")).startswith("/sub_a/p3a-plus-ui.md#h-")
                and str(a6.get("secMdAfterEditStart", "")).startswith("## 다이어그램과 수식"),
                f"fn={fn} a6={a6}",
            )

            toc = r_ui.get("toc") or {}
            runner.check(
                "④ 목차 클릭 도착 제목 강조·현재 제목 목차 표시 (한글 제목 포함)",
                toc.get("headingArrived") is True
                and toc.get("tocActiveText") == "끝 한국어 제목"
                and toc.get("tocActiveAria") == "location",
                str(toc),
            )

            fixed_toc = r_ui.get("fixedToc") or {}
            regular = fixed_toc.get("regular") or {}
            expanded = fixed_toc.get("expanded") or {}
            collapsed = fixed_toc.get("collapsed") or {}
            popup = fixed_toc.get("popup") or {}
            reopened = fixed_toc.get("reopened") or {}
            runner.check(
                "④ 고정 목차 접기와 설정 복원에서 읽기 위치·포커스·설정 저장",
                expanded.get("dock") == reopened.get("dock") == 216
                and regular.get("dock") == collapsed.get("dock") == 0
                and regular.get("content") == collapsed.get("content")
                and (collapsed.get("content") or 0) > (expanded.get("content") or 0)
                and expanded.get("content") == reopened.get("content")
                and expanded.get("line") is not None
                and expanded.get("line") == collapsed.get("line") == popup.get("line") == reopened.get("line")
                and regular.get("rail") is True
                and collapsed.get("rail") is True and collapsed.get("popup") is False
                and collapsed.get("fixedEnabled") is False and collapsed.get("saved") == "off"
                and collapsed.get("focused") == "btnOutline"
                and popup.get("popup") is True and popup.get("settingsAction") is False
                and popup.get("host") == "tocPane"
                and fixed_toc.get("settingOff") is True
                and reopened.get("rail") is False and reopened.get("popup") is False
                and reopened.get("host") == "outlineDock" and reopened.get("saved") == "on",
                str(fixed_toc),
            )

            wh = r_ui.get("wheel") or {}
            raw = r_ui.get("rawOnReq") or {}
            runner.check(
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
            runner.check(
                "⑥ 본문 폭 4단계(640/780/1080/1360px) 화면·인쇄 동일 규칙 및 기기별 저장",
                w.get("narrow", {}).get("maxWidth") == "640px"
                and w.get("narrow", {}).get("saved") == "narrow"
                and w.get("normal", {}).get("maxWidth") == "780px"
                and w.get("normal", {}).get("saved") == "normal"
                and w.get("wide", {}).get("maxWidth") == "1080px"
                and w.get("wide", {}).get("saved") == "wide"
                and w.get("xwide", {}).get("maxWidth") == "1360px"
                and w.get("xwide", {}).get("saved") == "xwide"
                and has_print_doc_width,
                f"widths={w} printRule={has_print_doc_width}",
            )

            ly = r_ui.get("layers") or {}
            ll = ly.get("lightLayers") or {}
            dl = ly.get("darkLayers") or {}
            runner.check(
                "⑦ 라이트·다크 테마 변수(셸/문서 층 분리) 및 하드코딩 색 0건",
                len(color_hits) == 0
                and bool(ll.get("shell")) and bool(ll.get("doc")) and ll.get("shell") != ll.get("doc")
                and bool(dl.get("shell")) and bool(dl.get("doc")) and dl.get("shell") != dl.get("doc")
                and ll.get("doc") != dl.get("doc"),
                f"hardcoded={len(color_hits)} light={ll} dark={dl}",
            )

            ui = r_ui.get("ui") or {}
            csp = r_ui.get("cspViolations") or []
            runner.check(
                "⑧ 아이콘 버튼 24×24 이상·aria-label·SVG만·메뉴 경로·편집기 Cmd/Ctrl+Shift+\\·상태바/읽기|편집 유지·CSP 0건",
                (ui.get("checkedIconBtns") or 0) >= 10
                and len(ui.get("badHit") or []) == 0
                and len(ui.get("nonSvgIconBtns") or []) == 0
                and ui.get("menuCount") == 8
                and a6.get("rightToggledInEditor") is True
                and ui.get("hasStatusbar") is True
                and ui.get("hasReadEditSeg") is True
                and len(csp) == 0,
                f"checked={ui.get('checkedIconBtns')} badHit={ui.get('badHit')} nonSvg={ui.get('nonSvgIconBtns')} menu={ui.get('menuCount')} editorKey={a6.get('rightToggledInEditor')} csp={len(csp)}",
            )

        # --- 4. 큰 워크스페이스 초기 스캔 중 1회 외부 변경 미유실 검증 ---
        big_ws = ws / "big_ws"
        big_ws.mkdir()
        for d_i in range(25):
            sub = big_ws / f"dir_{d_i:02d}"
            sub.mkdir()
            for f_i in range(25):
                (sub / f"doc_{f_i:02d}.md").write_text(f"# 문서 {d_i}-{f_i}\n\n본문.\n", encoding="utf-8")
        race_doc = big_ws / "p3a-plus-race.md"
        race_doc.write_text("# 초기 스캔 경쟁 시험\n\n" + "\n\n".join(f"문단 {i} 내용." for i in range(1, 70)), encoding="utf-8")
        runner.launch(["--root", big_ws, race_doc])
        time.sleep(0.15)
        marker_race = "초기_스캔_중_1회_외부_저장_반영_완료"
        race_doc.write_text(race_doc.read_text(encoding="utf-8") + f"\n\n{marker_race}\n", encoding="utf-8")
        r_race = runner.wait_report(lambda x: marker_race in (x.get("tail") or ""), timeout=12.0) or {}
        runner.check(
            "⑨ 새 루트 초기 스캔 중 1회 외부 변경 미유실 (감시 먼저 등록 + 해시 재확인)",
            marker_race in (r_race.get("tail") or ""),
            f"phase={r_race.get('phase')} changes={r_race.get('changes')} tail={r_race.get('tail')!r}",
        )

    runner.finish()


if __name__ == "__main__":
    main()
