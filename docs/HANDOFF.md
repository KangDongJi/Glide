# 개발 인계와 검증 상태

기능·IPC·파일 처리의 기준은 [스펙](../SPEC.md), 단계 순서는 [로드맵](ROADMAP.md), 설치기·서명 절차는 [배포 안내](RELEASE.md)에 있다.

## 구현 및 검증 상태

P01~P08의 MVP 기능이 구현되어 있다. Windows 디버그 검증에서 셸·저장·ERD·검색·링크·내보내기 주요 흐름을 확인했고, 디버그 NSIS 설치·제거와 파일 연결 정리를 검증했다.

| 플랫폼 | 재검증 또는 남은 항목 |
|---|---|
| macOS | P04 대형 문서 초기 로드와 미니맵 조작, 릴리스 서명·공증·첫 실행 |
| Windows | P02 2분 연속 쓰기 후 스크롤 앵커 유지, P04 대형 문서 응답성, 릴리스 설치본 |

## 플랫폼 검증 범위

| 검증 대상 | 확인할 항목 |
|---|---|
| macOS 디버그 앱 | P04 수용 시험의 대형 문서 초기 로드·편집 응답성과 미니맵 스크롤바 조작 |
| macOS 배포 | Developer ID 서명·공증·스테이플, Gatekeeper가 켜진 새 환경에서 최초 설치·실행, Markdown 파일 연결 |
| Windows 설치와 시작 | 설치본 콜드·웜 실행 및 미저장 확인을 기존 인스턴스가 없는 환경에서 재검증, 릴리스 설치기 확인 |
| Windows 렌더링 | 대형 문서의 편집 입력·외부 변경 반영 지연, 인쇄·PDF |
| Windows 저장·감시 | 2분 연속 쓰기 뒤 스크롤 앵커 이동, 경로 재확인 API와 ACL 보존 확인. P03 재시험에서 자체 보고서가 시간 안에 생성되지 않아 시험 환경 확인 필요 |
| 시스템 클립보드 | 실제 OS 클립보드 이미지에서 PNG 저장과 Markdown 링크 삽입까지 확인 |

시스템 클립보드 확인은 디버그 RGBA 입력을 쓰는 자동 시험과 구분한다. 플랫폼별 완료 기준은 [SPEC §10](../SPEC.md#10-구현-단계와-완료-기준)과 [남은 검증](../SPEC.md#13-남은-검증)에 있다.

## 수용 시험

디버그 앱을 먼저 빌드하고 GUI 세션에서 저장소 루트를 기준으로 실행한다. macOS 스크립트는 `src-tauri/target/debug/bundle/macos/md-viewer.app`을, Windows 스크립트는 `src-tauri/target/debug/md-viewer.exe`를 사용한다.

| 단계 | 실행 대상 |
|---|---|
| P01 앱 셸 | 디버그 앱의 `MDV_SELFTEST` 자체 보고서 |
| P02 뷰어 코어 | [p1b_acceptance.py](../scripts/p1b_acceptance.py), 2분 연속 쓰기 시험은 `--burst-seconds 120` |
| P03 편집 | [p2_acceptance.py](../scripts/p2_acceptance.py) |
| P04 렌더링 확장 | [p3a_acceptance.py](../scripts/p3a_acceptance.py) |
| P05 읽기 화면 보강 | [p3a_plus_acceptance.py](../scripts/p3a_plus_acceptance.py) |
| P06 ERD | [p3b_acceptance.py](../scripts/p3b_acceptance.py) |
| P07 편의·배포 | [p4_acceptance.py](../scripts/p4_acceptance.py), 배포 설치 검증은 별도 |
| P08 문서 연결·내보내기 | [p5_acceptance.py](../scripts/p5_acceptance.py) |

- macOS에서 백그라운드 앱의 `requestAnimationFrame`이 지연되면 P04 입력 지연·미니맵 보고서에 영향을 줄 수 있다. 시험 창이 전면에 있는 상태에서 재실행한다.
- 테스트용 세션과 복구 사본은 자체 보고서 모드에서 `MDV_SELFTEST_DATA`로 지정한 경로를 사용한다. 평소 사용하는 문서와 설정을 시험에 사용하지 않는다.
- 브라우저 미리보기는 모의 Tauri API를 사용한다. 네이티브 IPC, 파일 연결, 실제 저장·감시 검증은 디버그 앱에서 수행한다.

## 코드 위치

| 기능 | 주요 파일 |
|---|---|
| 앱 시작, 열기, 경로 정책 | `main.rs`, `open_queue.rs`, `commands.rs`, `paths.rs` |
| 로컬·원격 이미지, 렌더링 | `protocol.rs`, `remote.rs`, `render.rs`, `frontmatter.rs` |
| 편집·충돌·저장·복구 | `state.rs`, `edit.rs`, `save.rs`, `fileio.rs`, `paste.rs` |
| 트리·감시·스크롤 앵커 | `tree.rs`, `watcher.rs`, `anchor.rs`, `ui/tree.js`, `ui/viewer.js` |
| 검색·링크·세션 | `search.rs`, `session.rs`, `ui/p4.js`, `ui/p5.js` |
| 다이어그램·Git 변경·내보내기 | `erd.rs`, `gitdiff.rs`, `export.rs`, `ui/diagram.js`, `ui/erd.js` |

Rust 파일은 `src-tauri/src/`에 있다. 새 IPC 명령은 `build.rs`, `main.rs`, `capabilities/main.json`, 미리보기 모의 API에 함께 등록한다.
