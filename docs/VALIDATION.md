# 개발 검증 절차

[스펙 §10](../SPEC.md#10-구현-단계와-완료-기준)에 단계별 합격 조건을, [인계 문서](HANDOFF.md#구현-및-검증-상태)에 실측 결과와 남은 항목을 기록한다. 설치기와 서명·공증 검증은 [배포 안내](RELEASE.md)를 따른다.

## 기본 검증

저장소 루트에서 Rust 테스트를 실행한 뒤, 해당 OS의 디버그 앱을 다시 빌드하고 P02 기본 수용 시험을 실행한다. 수용 시험에는 GUI 세션이 필요하다.

```sh
cargo test --manifest-path src-tauri/Cargo.toml
```

macOS

```sh
(cd src-tauri && cargo tauri build --debug --bundles app) && \
  python3 -I scripts/p1b_acceptance.py
```

Windows PowerShell

```powershell
Push-Location src-tauri
try {
    cargo tauri build --debug --no-bundle
} finally {
    Pop-Location
}
```

빌드가 성공하면 저장소 루트에서 실행한다.

```powershell
python -I scripts/p1b_acceptance.py
```

## 수용 시험

수용 시험 스크립트는 기본 Cargo 출력 경로를 사용한다. Windows에서는 `src-tauri/target/debug/md-viewer.exe`, macOS에서는 `src-tauri/target/debug/bundle/macos/MarkGlide.app` 안의 `Contents/MacOS/md-viewer`를 실행한다. 아래 스크립트는 저장소 루트에서 `python3 -I <스크립트>` 또는 Windows의 `python -I <스크립트>`로 실행한다.

| 단계 | 실행 대상 |
|---|---|
| P01 앱 셸 | [디버그 앱 자체 보고서](#디버그-앱-자체-보고서) |
| P02 뷰어 코어 | [p1b_acceptance.py](../scripts/p1b_acceptance.py), 기본 20초 연속 쓰기, 2분 시험은 `--burst-seconds 120` |
| P03 편집 | [p2_acceptance.py](../scripts/p2_acceptance.py) |
| P04 렌더링 확장 | [p3a_acceptance.py](../scripts/p3a_acceptance.py) |
| P05 읽기 화면 보강 | [p3a_plus_acceptance.py](../scripts/p3a_plus_acceptance.py) |
| P06 ERD | [p3b_acceptance.py](../scripts/p3b_acceptance.py) |
| P07 편의·배포 | [p4_acceptance.py](../scripts/p4_acceptance.py), 설치 검증은 [배포 안내](RELEASE.md) 참고 |
| P08 문서 연결·내보내기 | [p5_acceptance.py](../scripts/p5_acceptance.py) |
| P09 에이전트 문서 도구 | [P09 완료 기준](../SPEC.md#149-완료-기준), 체크박스 확인용 [security.md](../fixtures/p1a/workspace/security.md)의 복사본 |
| P10 플로차트 도구 | [flowchart.md](../fixtures/p10/flowchart.md)의 기대값과 [P10 완료 기준](../SPEC.md#149-완료-기준) |
| P11 문서 탭 | [p11_acceptance.py](../scripts/p11_acceptance.py), [P11 전체 완료 기준](../SPEC.md#149-완료-기준) |

macOS에서 백그라운드 앱의 `requestAnimationFrame` 지연으로 P04 입력 지연이나 미니맵 보고서에 영향을 받으면 시험 창을 전면에 둔 상태로 재실행한다. Windows에서 일반 앱이 이미 떠 있으면 단일 인스턴스 동작으로 시험 인수가 기존 창에 전달될 수 있다.

### 디버그 앱 자체 보고서

디버그 앱을 `MDV_SELFTEST=<보고서 JSON 경로>`로 실행하면 [UI의 SelfTest](../ui/app.js)가 결과를 기록한다. `debug_report`는 릴리스 빌드에서 파일을 쓰지 않는다. 시험용 세션과 복구 사본이 필요하면 `MDV_SELFTEST_DATA`에 별도 임시 디렉터리를 지정하고, 시험용 문서를 사용한다.

macOS에서 P01 셸을 확인하는 예시다.

```sh
open -n --env MDV_SELFTEST="$TMPDIR/markglide-shell.json" \
  -a src-tauri/target/debug/bundle/macos/MarkGlide.app \
  fixtures/p1a/workspace/security.md
```

Windows PowerShell에서는 새 시험 셸에서 실행한 뒤 임시 보고서를 확인한다.

```powershell
$env:MDV_SELFTEST = Join-Path $env:TEMP ('markglide-shell-' + $PID + '.json')
& .\src-tauri\target\debug\md-viewer.exe (Resolve-Path fixtures/p1a/workspace/security.md).Path
```

## 골든 파일 갱신

렌더링 출력을 의도적으로 바꿨으면 macOS에서 아래 명령을 실행하고 [골든 HTML](../src-tauri/tests/render/)의 diff를 직접 검토한다.

```sh
UPDATE_GOLDEN=1 cargo test --manifest-path src-tauri/Cargo.toml golden
```

## 브라우저 미리보기

저장소 루트에서 서버를 실행하고 `http://localhost:8766/preview`를 연다. Windows에서는 `python3` 대신 `python`을 사용한다. 기본 포트가 이미 사용 중이면 스크립트 뒤에 포트 번호를 지정한다.

```sh
python3 -I devtools/preview/serve.py
```

디자인 변경은 [프로토타입 원본](../prototypes/md-viewer-ui.html)에 반영하고 `/preview`에서 확인한다. 기존 프로토타입 경로도 `/preview`로 연결된다.

앱 적용 이후에는 `/app-preview`로 실제 `ui/` 파일과 [모의 Tauri API](../devtools/preview/mock-tauri.js)를 검증한다. 빈 화면은 `/app-preview?empty=1`, Windows 동작은 `/app-preview?platform=windows`, 느린 렌더링은 `/app-preview?renderDelay=400`(밀리초)에서 확인한다. 네이티브 IPC·파일 연결·저장·감시는 디버그 앱에서 확인한다.

샘플 문서나 렌더링 결과를 갱신할 때는 `src-tauri/`에서 아래 명령을 실행한다. 앱과 같은 렌더러가 출력한 JSON을 확인한 뒤 [미리보기 샘플](../devtools/preview/sample-docs.json)에 반영한다.

```sh
cargo run -q --example render_md -- ../devtools/preview/workspace/docs/architecture.md ../devtools/preview/workspace/docs/adr/007-idempotency.md
```
