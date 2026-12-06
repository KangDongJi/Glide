"""P11 문서 탭 수용 시험 (SPEC §14.9 P11, macOS·Windows 디버그 빌드).

디버그 앱의 실제 IPC와 탭별 CodeMirror 편집 이력, 세션 복원, 네이티브 탭 닫기를 확인한다.
"""
from __future__ import annotations

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import AcceptanceRunner, temporary_workspace


def run_p11_case(runner: AcceptanceRunner, cli_args, data_dir: Path, case: str):
    runner.launch(cli_args, data_dir=data_dir, extra_env={"MDV_P11_CASE": case})
    data = runner.wait_report(lambda x: x.get("phase") == "p11", timeout=30.0, interval=0.1)
    runner.stop_app()
    if not data or data.get("phase") != "p11":
        raise SystemExit(f"P11({case}) 자체 보고서가 생성되지 않았습니다")
    return data


def main():
    runner = AcceptanceRunner("p11")

    with temporary_workspace("mdv-p11-", on_exit=runner.stop_app) as root:
        first, second = root / "a.md", root / "b.md"
        first.write_text("# A\n", encoding="utf-8")
        second.write_text("# B\n", encoding="utf-8")
        data_dir = root / "data"

        edited = run_p11_case(runner, [first, second], data_dir, "edit")
        restored = run_p11_case(runner, [root], data_dir, "restore")

        saved_root = root / "saved-tabs"
        saved_root.mkdir()
        documents = [saved_root / f"tab-{number}.md" for number in range(1, 10)]
        for document in documents:
            document.write_text(f"# {document.stem}\n", encoding="utf-8")
        saved_tab = run_p11_case(runner, documents, root / "saved-data", "saved-tab")

        checks = {**edited.get("checks", {}), **restored.get("checks", {}), **saved_tab.get("checks", {})}
        expected = [
            ("twoTabs", "두 문서 탭 열기"),
            ("sourceOnlyDeferred", "원문 단독 편집 중 미리보기 지연"),
            ("readAfterEdit", "편집 후 읽기 전환 시 초안 반영"),
            ("otherTabClean", "다른 탭 전환 시 미편집 상태 유지"),
            ("draft", "복귀 후 편집 초안 유지"),
            ("draftPreview", "복귀 후 초안 미리보기 유지"),
            ("undo", "탭 전환 복귀 후 실행 취소"),
            ("duplicate", "이미 열린 문서 재열기 시 기존 탭 이동"),
            ("restoredOrder", "재실행 시 탭 목록·순서 복원"),
            ("restoredActive", "재실행 시 활성 탭 복원"),
            ("nativeCloseTab", "네이티브 탭 닫기 메뉴 동작"),
            ("savedTabUndo", "저장 후 8개 탭 방문 뒤 복귀해 실행 취소"),
        ]
        errors = {k: v for k, v in (("edit", edited.get("error")), ("savedTab", saved_tab.get("error"))) if v}
        for key, label in expected:
            runner.check(f"{label} ({key})", checks.get(key) is True, str(errors) if not checks.get(key) and errors else "")

    runner.finish()


if __name__ == "__main__":
    main()
