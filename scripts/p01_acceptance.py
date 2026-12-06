"""P01 앱 셸·보안 수용 시험 (SPEC §10 P01, macOS·Windows 디버그 빌드).

fixtures/p1a/workspace/security.md 와 한글·공백 경로 문서를 열어 자체 보고서로 판정한다.
원격 이미지 실제 다운로드 확인은 네트워크가 필요하므로 `--with-network` 옵션으로 선택 실행한다.

사용법: python3 -I scripts/p01_acceptance.py [--with-network]
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import AcceptanceRunner, ROOT


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--with-network", action="store_true", help="원격 이미지 실제 다운로드 허용 여부까지 검증")
    args = ap.parse_args()

    runner = AcceptanceRunner("p01")
    sec_doc = ROOT / "fixtures/p1a/workspace/security.md"
    ko_doc = ROOT / "fixtures/p1a/workspace/한글 폴더/문서 1.md"

    # 1. security.md 자체 보고서 (정화·로컬 이미지·경로 경계·IPC·탐색 차단·원격 SSRF 차단)
    runner.launch_doc(sec_doc)
    r = runner.wait_report(lambda x: x.get("docName") == "security.md" and "security" in x, timeout=20.0)
    if not r:
        runner.check("P01 보안 보고서 수신", False, "시간 초과")
        runner.finish()

    sec = r.get("security") or {}
    unp = sec.get("unpermittedCommand") or {}
    runner.check(
        "① 정상 첫 화면·트리·frontmatter 표시",
        r.get("documentTitle", "").startswith("security.md")
        and (r.get("treeRows") or 0) >= 2
        and r.get("frontmatterTable") == ["title", "status"],
        f"title={r.get('documentTitle')!r} treeRows={r.get('treeRows')} fm={r.get('frontmatterTable')}",
    )
    runner.check(
        "② 문서 정화(<script>·on*·javascript: 링크 제거)",
        r.get("scriptElementsInDoc") == 0
        and r.get("elementsWithOnAttrs") == 0
        and r.get("javascriptHrefs") == 0,
        f"script={r.get('scriptElementsInDoc')} on*={r.get('elementsWithOnAttrs')} js={r.get('javascriptHrefs')}",
    )

    probes = r.get("probes") or []
    imgs = {img.get("alt"): img.get("loaded") for img in (r.get("images") or [])}
    runner.check(
        "③ 로컬 이미지 허용 + 루트 밖(%2E%2E·심볼릭 링크)·잘못된 grant·비이미지 거부",
        probes == [True, False, False, False, False]
        and imgs.get("logo") is True
        and not imgs.get("escape")
        and not imgs.get("link")
        and not imgs.get("missing")
        and not imgs.get("remote")
        and len(r.get("placeholders") or []) >= 3,
        f"probes={probes} imgs={imgs}",
    )
    runner.check(
        "④ 미허용 명령 거부·위조 요청 ID 거부·루트 밖 문서 링크 거부",
        unp.get("allowed") is False
        and sec.get("forgedOpenRequest") == "PathDenied"
        and sec.get("linkOutsideRoot") == "PathDenied",
        f"unpermitted={unp.get('allowed')} forged={sec.get('forgedOpenRequest')} linkEscape={sec.get('linkOutsideRoot')}",
    )
    runner.check(
        "⑤ window.open·최상위 mdlocal·같은 호스트 비진입 경로 탐색 차단",
        sec.get("newWindow") == "blocked"
        and sec.get("topLevelMdlocalNavigation") == "blocked"
        and sec.get("sameHostNonEntryNavigation") == "blocked",
        f"win={sec.get('newWindow')} mdlocal={sec.get('topLevelMdlocalNavigation')} sameHost={sec.get('sameHostNonEntryNavigation')}",
    )

    rem = r.get("remote") or {}
    remote_ok = (
        rem.get("beforeAllow") is False
        and rem.get("base") is True
        and rem.get("privateAfterAllow") is False
        and rem.get("metadataAfterAllow") is False
        and rem.get("wrongGrant") is False
        and rem.get("otherDoc") is False
        and (not args.with_network or rem.get("afterAllow") is True)
    )
    runner.check(
        "⑤-b 원격 이미지 기본 차단·SSRF/grant/문서 격리" + ("·허용 후 로드" if args.with_network else ""),
        remote_ok,
        str(rem),
    )

    # 2. 한글·공백 경로 문서 콜드 스타트 + 워크스페이스 안 상위 폴더 이미지 로드
    runner.launch(["--root", ROOT / "fixtures/p1a/workspace", ko_doc])
    r_ko = runner.wait_report(lambda x: x.get("docName") == "문서 1.md" and "images" in x, timeout=20.0) or {}
    ko_imgs = {img.get("alt"): img.get("loaded") for img in (r_ko.get("images") or [])}
    runner.check(
        "⑥ 한글·공백 경로 콜드 스타트 및 상위 폴더 이미지 로드",
        r_ko.get("docName") == "문서 1.md"
        and r_ko.get("documentTitle", "").startswith("문서 1.md")
        and ko_imgs.get("logo") is True,
        f"doc={r_ko.get('docName')!r} imgs={ko_imgs} os={os.name}",
    )

    runner.finish()


if __name__ == "__main__":
    main()
