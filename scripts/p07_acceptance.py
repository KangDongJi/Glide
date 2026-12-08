"""P07 편의·배포 수용 시험 (SPEC §10 P07, macOS·Windows 디버그 빌드).

검증 항목:
  ① 오프라인(빈 캐시) 내장 기능 동작: 외부 CDN 참조 0건 정적 감사 + 빈 데이터 폴더에서 Mermaid·KaTeX(폰트 포함)·highlight.js·CM6 정상 동작·CSP 위반 0건
  ② 빠른 열기: 네이티브 메뉴 이벤트·방향키 포커스·필터 후 Enter로 문서 전환
  ③ 전체 검색(Cmd/Ctrl+Shift+F) + 경량 역색인: 요청 교체·취소 후 이전 reqId 결과 0건, 2MB 초과 제외
  ④ 문서 이동 히스토리(뒤로/앞으로) + 편집기 포커스 안 Cmd+[ 비충돌(CM6 들여쓰기 보존)
  ⑤ 복수 파일 열기 대기 목록: 다른 작업 폴더의 파일은 사이드바 상단 대기 목록에 표시
  ⑥ 세션 복원 및 우선순위: 인수 없이 재실행 시 마지막 문서·패널 상태 복원, 명시적 파일 인수 시 명시적 파일 우선 + 패널 상태 복원
  ⑦ 상태 바: 인코딩·개행·단어 수·읽기 시간·수정 시각, 평상시 감시 문구와 문서 경로 숨김
  ⑧ 배포 설정 정합성(tauri.conf.json, docs/RELEASE.md) 및 외부 CDN 참조 0건
  ⑨ 대기 목록 항목은 미저장 확인 취소 시 유지, 열기 성공·실패 시 제거
  ⑩ 네이티브 찾기·정규식 및 우측 패널의 방향키 너비 조절·세션 복원
  ⑪ 한글 조합 확정 후 문서 내 찾기 결과 갱신
"""
from __future__ import annotations

import json
from pathlib import Path
import re
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import AcceptanceRunner, ROOT, temporary_workspace


def audit_offline_and_config():
    # 1) ui/ 정적 자산 외부 CDN/http 참조 0건 감사 (vendor 제외)
    ext_refs = []
    for p in (ROOT / "ui").iterdir():
        if p.is_file() and p.suffix in (".html", ".css"):
            txt = p.read_text(encoding="utf-8")
            for m in re.finditer(r"""(?:src|href)\s*=\s*["']https?://|@import\s+["']https?://|url\(\s*["']?https?://""", txt, re.I):
                ext_refs.append(f"{p.name}:{m.group(0)}")
    # 2) tauri.conf.json 배포 설정 검증 (CSS 하드코딩 색 감사는 P05에서 전담)
    conf = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    bundle = conf.get("bundle") or {}
    fa = (bundle.get("fileAssociations") or [{}])[0]
    win = bundle.get("windows") or {}
    mac = bundle.get("macOS") or {}
    cfg_ok = (
        set(fa.get("ext") or []) >= {"md", "markdown"}
        and (win.get("webviewInstallMode") or {}).get("type") == "embedBootstrapper"
        and (win.get("nsis") or {}).get("installMode") == "currentUser"
        and mac.get("hardenedRuntime") is True
        and bool(mac.get("minimumSystemVersion"))
        and (ROOT / "docs/RELEASE.md").is_file()
    )
    return ext_refs, cfg_ok


def main():
    runner = AcceptanceRunner("p07")

    ext_refs, cfg_ok = audit_offline_and_config()
    runner.check(
        "⑧ 배포 설정(tauri.conf.json·RELEASE.md)·외부 CDN 0건",
        len(ext_refs) == 0 and cfg_ok,
        f"extRefs={ext_refs} cfgOk={cfg_ok}",
    )

    with temporary_workspace("mdv-p07-", on_exit=runner.stop_app) as root:
        ws = root / "ws"
        ws.mkdir()
        data_dir = root / "empty-data"

        main_doc = ws / "p4-main.md"
        # 상태 바의 LF 표시를 두 플랫폼에서 같은 원문으로 확인한다 (Python 3.9 호환).
        with main_doc.open("w", encoding="utf-8", newline="\n") as f:
            f.write(
                """# P4 메인 문서

검색대상_이전 토큰이 여기에 있습니다.

```rust
fn main() {
    let answer = 42;
    println!("{}", answer);
}
```

$$
E = mc^2
$$

```mermaid
graph LR
  A[오프라인] --> B[내장 렌더링]
```
"""
            )
        second_doc = ws / "p4-second.md"
        second_doc.write_text("# P4 두 번째 문서\n\n멱등키_고유토큰 본문 1입니다.\n\n1장, 1a, 1절\n", encoding="utf-8")
        third_doc = ws / "p4-third.md"
        third_doc.write_text("# P4 세 번째 문서\n\n멱등키_고유토큰 본문 2입니다.\n", encoding="utf-8")
        huge_doc = ws / "huge-over-2mb.md"
        huge_doc.write_text("멱등키_고유토큰 " + ("x" * (2 * 1024 * 1024 + 500)) + "\n", encoding="utf-8")

        # --- Run 1: 다중 파일 열기 + 오프라인 내장 기능 + 검색 + 빠른 열기 + 히스토리 + 세션 저장 ---
        another_root = root / "queued"
        another_root.mkdir()
        queued_second = another_root / second_doc.name
        queued_third = another_root / third_doc.name
        queued_second.write_bytes(second_doc.read_bytes())
        queued_third.write_bytes(third_doc.read_bytes())
        missing_doc = another_root / "p4-missing.md"
        runner.launch([main_doc, queued_second, queued_third, missing_doc], data_dir=data_dir)
        r1 = runner.wait_report(lambda x: x.get("phase") == "p4-main", timeout=30.0) or {}
        if r1.get("phase") != "p4-main":
            runner.check("P07 메인 보고서 수신", False, f"시간 초과: {r1}")
            runner.finish()

        off = r1.get("offline") or {}
        csp = r1.get("cspViolations") or []
        runner.check(
            "① 오프라인(빈 캐시) 내장 기능(Mermaid·KaTeX+폰트·highlight.js·CM6) 및 CSP 위반 0건",
            off.get("mermaidOk") is True
            and off.get("katexOk") is True
            and off.get("katexFontLoaded") is True
            and off.get("hljsOk") is True
            and off.get("cmLoaded") is True
            and len(csp) == 0,
            f"offline={off} csp={len(csp)}",
        )

        qo = r1.get("quickOpen") or {}
        runner.check(
            "② 빠른 열기 메뉴 이벤트·방향키 선택·필터·Enter 전환",
            qo.get("menuOpenedQuick") is True
            and qo.get("quickMovedSelection") is True
            and qo.get("quickOpenedDoc") == "p4-second.md",
            str(qo),
        )

        sr = r1.get("search") or {}
        runner.check(
            "③ 전체 검색(+경량 역색인) 요청 교체·취소 후 이전 reqId 결과 0건·2MB 초과 제외",
            sr.get("hitCount") == 2
            and sr.get("hitsRels") == ["p4-second.md", "p4-third.md"]
            and sr.get("hugeExcluded") is True
            and sr.get("doneReqId") == sr.get("activeReqId")
            and sr.get("cancelHitCount") == 0,
            str(sr),
        )

        hi = r1.get("history") or {}
        runner.check(
            "④ 문서 이동 히스토리(뒤로/앞으로) 및 편집기 Cmd+[ 비충돌",
            hi.get("stayedInSecondOnCmdBracket") is True
            and hi.get("afterBackDoc") == "p4-main.md"
            and hi.get("afterForwardDoc") == "p4-second.md",
            str(hi),
        )

        qu = r1.get("queue") or {}
        runner.check(
            "⑤ 복수 파일 열기 대기 목록 표시 (SPEC §8.1)",
            qu.get("queueVisible") is True
            and qu.get("queueNames") == ["p4-second.md", "p4-third.md", "p4-missing.md"],
            str(qu),
        )
        runner.check(
            "⑨ 열기 대기 목록: 미저장 취소·재시도 성공·실패한 요청 정리 (SPEC §8.1)",
            qu.get("keptOnCancel") is True
            and qu.get("removedOnSuccess") is True
            and qu.get("removedOnFailure") is True,
            str(qu),
        )

        sb = r1.get("statusbarText") or ""
        runner.check(
            "⑦ 상태 바 정보와 평상시 감시 문구·문서 경로 숨김",
            "UTF-8" in sb and "LF" in sb and "CRLF" not in sb and "단어" in sb
            and "분" in sb and "수정 " in sb and "감시 중" not in sb and "p4-main.md" not in sb,
            repr(sb),
        )

        # --- Run 2: 인수 없이 재실행 → 세션 복원 ---
        runner.launch([], data_dir=data_dir)
        r2 = runner.wait_report(lambda x: x.get("phase") == "p4-session-restore", timeout=20.0) or {}
        restore_ok = (
            r2.get("phase") == "p4-session-restore"
            and r2.get("docName") == "p4-second.md"
            and r2.get("sidebarHidden") is True
            and len(r2.get("cspViolations") or []) == 0
        )

        # --- Run 3: 명시적 파일 인수 → 세션 복원보다 명시적 열기 우선 ---
        runner.launch(["--root", ws, third_doc], data_dir=data_dir)
        r3 = runner.wait_report(lambda x: x.get("phase") == "p4-explicit-priority", timeout=20.0) or {}
        priority_ok = (
            r3.get("phase") == "p4-explicit-priority"
            and r3.get("docName") == "p4-third.md"
            and r3.get("sidebarHidden") is True
            and len(r3.get("cspViolations") or []) == 0
        )
        runner.check(
            "⑥ 세션 복원(마지막 문서·패널 상태) 및 명시적 열기 요청 우선순위 (SPEC §8.1, §8.2)",
            restore_ok and priority_ok,
            f"restore={r2} explicit={r3}",
        )

        native = r1.get("nativeUi") or {}
        native_width = native.get("chosenRightWidth", 0)
        runner.check(
            "⑩ 네이티브 찾기·정규식·우측 패널 방향키 너비 조절·재시작 복원",
            native.get("menuOpenedFind") is True
            and native.get("menuOpenedEditorFind") is True
            and native.get("findRegexWorks") is True
            and native.get("invalidRegexShown") is True
            and native.get("editorRegexWorks") is True
            and native_width > native.get("widthBefore", 0) > 0
            and r2.get("rightWidth") == native_width
            # 기기별 미니맵 설정은 시험 전후에 같아야 한다
            and len(set(native.get("minimapPref") or [])) == 1
            and len(set(r2.get("minimapPref") or [])) == 1,
            f"native={native} restoredWidth={r2.get('rightWidth')} restoredPref={r2.get('minimapPref')}",
        )
        preview_hangul = native.get("previewHangulFind")
        editor_hangul = native.get("editorHangulFind")
        expected_hangul = {"prefixCount": "1 / 4", "composingCount": "1 / 4", "committedCount": "1 / 1", "asciiFound": True}
        runner.check(
            "⑪ 본문·편집기에서 한글 조합 확정 뒤 전체 검색어로 갱신",
            preview_hangul == expected_hangul and editor_hangul == expected_hangul,
            f"preview={preview_hangul} editor={editor_hangul}",
        )

    runner.finish()


if __name__ == "__main__":
    main()
