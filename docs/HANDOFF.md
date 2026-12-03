# 개발 인계와 검증 상태

기능·IPC·파일 처리의 기준은 [스펙](../SPEC.md), 단계 순서는 [로드맵](ROADMAP.md), 설치기·서명 절차는 [배포 안내](RELEASE.md)에 있다.

## 구현 및 검증 상태

P01~P08의 MVP 기능이 구현되어 있다. Windows 디버그 검증에서 셸·저장·ERD·검색·링크·내보내기 주요 흐름을 확인했다. Windows 릴리스 NSIS의 설치·실행·제거와 파일 연결 복원도 검증했다.

| 플랫폼 | 재검증 또는 남은 항목 |
|---|---|
| macOS | P04 대형 문서 초기 로드와 미니맵 조작, 릴리스 서명·공증·첫 실행 |
| Windows | P02 2분 연속 쓰기 앵커·최종본 수렴, P04 대형 문서 응답성 |

## P09·P10 구현과 수용 시험

P09 변경 기록·읽기 체크박스·외부 편집기와 P10 플로차트 탐색을 구현했다. P09·P10의 기능별 플랫폼 수용 시험은 아직 실행하지 않았다.

## P11 문서 탭

한 작업 폴더의 여러 문서 사이에서 편집 상태를 전환하고, 폴더별 열린 문서와 앵커를 복원한다. 배경 문서의 재검사는 파일별로 합치고 활성 문서를 우선한다.

Windows 디버그 빌드에서 P11 핵심 8/8, P02 기본 14/14, P03 15/15, P07 9/9를 확인했다. Rust 단위 시험은 90개 통과, 원격 네트워크 시험 1개 제외다. P11의 20탭 응답 시간·5MB 초과 편집 상태와 macOS 단축키는 실측이 남아 있다.

네이티브 메뉴 통합 후 Windows 디버그 빌드에서 P11 9/9, P02 기본 14/14, P07 10/10을 통과했다. P11 자체 시험은 메뉴의 탭 닫기 이벤트가 활성 탭을 닫고 다음 탭을 표시하는 것을 확인한다.

## UI 구조 개선 (2026-12-03)

- 문서·트리 메뉴, 우측 탭, 빠른 열기와 전체 검색을 키보드로 탐색할 수 있다. 우측 패널 너비는 드래그 또는 방향키로 조절하고 세션에서 복원한다.
- 트리 메뉴의 새 문서는 앱 대화상자에서 입력하며 파일 관리자 이름은 OS에 맞춰 표시한다. 빈 화면은 최근 문서와 폴더의 로딩·문서 없음 상태를 표시한다. 저장 상태는 제목 옆, 실패 상세는 본문 상단에 표시한다.
- 기존 IPC의 `rightWidth`·`rootGen` 필드에 맞춰 미리보기도 갱신했다.
- Windows 디버그 앱 수용 시험(검증 당시 작업 트리): `p1b` 14/14(기본 20초 연속 쓰기), `p2` 15/15, `p3a_plus` 9/9, `p4` 9/9(열기 대기 목록 추가 시험 포함). `p3a` ⑪·⑫는 기준 빌드에서도 실패한 항목으로 이번 회귀 판정에서 제외했다.
- Chromium 디자인 미리보기에서 라이트·다크 화면, 키보드 탐색과 포커스 복귀, 우측 패널 드래그·세션 복원, 최근 문서와 폴더 상태, 새 문서 생성·취소, 저장 실패·재시도를 확인했다. 기본 8766 포트 접속이 시간 초과되어 같은 서버를 임시 루프백 포트에서 실행했다.

### 네이티브 메뉴 후속 (2026-12-03)

- [SPEC §3.1](../SPEC.md#31-3단-레이아웃)의 파일·편집·보기 메뉴와 기존 열기·편집·미저장 확인 경로를 연결했다. Windows 실제 창에서 메뉴·단축키 표시 및 문서가 없을 때 저장·인쇄·찾기 비활성화를 확인했다.
- Windows 디버그 수용 시험 P07 10/10. 메뉴 이벤트로 빠른 열기를 열고, 입력에 포커스를 유지한 채 방향키로 선택했다. 읽기·CM6 편집 모드의 찾기 분기와 우측 패널 `232→248px` 조절·재시작 복원도 확인했다.
- Rust 82개 통과·1개 제외, P02 기본 20초 시험 14/14, P03 15/15, P05 9/9. 네이티브 메뉴의 항목 실행·가속키·미저장 닫기 직접 조작과 macOS 시스템 메뉴 실기는 추가 확인이 필요하다.

## 플랫폼 검증 범위

| 검증 대상 | 확인할 항목 |
|---|---|
| macOS 디버그 앱 | P04 수용 시험의 대형 문서 초기 로드·편집 응답성과 미니맵 스크롤바 조작 |
| macOS 배포 | Developer ID 서명·공증·스테이플, Gatekeeper가 켜진 새 환경에서 최초 설치·실행, Markdown 파일 연결 |
| Windows 설치와 시작 | x64 미서명 릴리스의 설치·제거, `.md` 콜드·`.markdown` 웜 시작, 미저장 확인의 취소·저장 통과 |
| Windows 렌더링 | 대형 문서의 편집 입력·외부 변경 반영 지연, 인쇄·PDF |
| Windows 저장·감시 | 2분 연속 쓰기 뒤 앵커와 최종본 수렴, 경로 재확인 API와 ACL 보존 확인 |
| 시스템 클립보드 | 실제 OS 클립보드 이미지에서 PNG 저장과 Markdown 링크 삽입까지 확인 |

시스템 클립보드 확인은 디버그 RGBA 입력을 쓰는 자동 시험과 구분한다. 플랫폼별 완료 기준은 [SPEC §10](../SPEC.md#10-구현-단계와-완료-기준)과 [남은 검증](../SPEC.md#13-남은-검증)에 있다.

### Windows 재검증 (2026-12-03)

현재 소스에서 x64 디버그 앱을 다시 빌드했다. `cargo test --locked`는 82개 통과, 1개 제외다.

| 단계 | 결과 |
|---|---|
| P02 | 2분 쓰기 시험은 12/14, 추적을 켠 재시험은 11/14였다. 두 번 모두 앵커는 유지됐고 최종본 수렴·작성 중 해제는 실패했다. 첫 시험의 디스크 마지막 줄은 1065였고 실패 시 보고서에서 읽은 줄은 899였다. 재시험 보고서에서 Rust 이벤트 시각→JS 수신은 최대 `9.399초`, 같은 이벤트의 JS 수신→DOM 반영은 `37ms`였다. 재시험 중 CP949 보고서가 누락됐으나 파일 단독 콜드 실행에서는 `CP949`·`CRLF` 표시를 확인했다. |
| P03 | 15/15. 자체 보고서를 수신했고 Windows 공유 위반 복구까지 통과했다. |
| P04 | 11/13. 미니맵·CSP·Mermaid PNG 통과. 대형 문서 편집 입력 `p95=80.4ms`, 외부 변경 종단 간 `1,166ms`로 기준 미달. 캐시 30/30, UI 반영 `206ms`, 쓰기 종료→Rust 이벤트 `675ms`. |
| P01·P07 릴리스 | 미서명 x64 NSIS 임시 설치. 등록된 파일 연결로 한글·공백 경로의 `.md` 콜드 열기와 `.markdown` 웜 열기를 확인했다. 두 번째 실행은 기존 창으로 전달됐다. 미저장 확인에서 취소하면 편집본을 유지했고, 재시도에서 저장을 누르면 디스크에 반영한 뒤 새 문서를 열었다. 제거 후 기존 연결과 앱 세션을 복원했다. |

## 수용 시험

디버그 앱을 먼저 빌드하고 GUI 세션에서 저장소 루트를 기준으로 실행한다. macOS 스크립트는 `src-tauri/target/debug/bundle/macos/MarkGlide.app`을, Windows 스크립트는 `src-tauri/target/debug/md-viewer.exe`를 사용한다.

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
| P09 에이전트 문서 도구 | [P09 완료 기준](../SPEC.md#149-완료-기준), 체크박스 확인용 [security.md](../fixtures/p1a/workspace/security.md)의 복사본 |
| P10 플로차트 도구 | [flowchart.md](../fixtures/p10/flowchart.md)의 기대값과 [P10 완료 기준](../SPEC.md#149-완료-기준) |
| P11 문서 탭 | [p11_acceptance.py](../scripts/p11_acceptance.py), [P11 전체 완료 기준](../SPEC.md#149-완료-기준) |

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
| P09 변경 기록·체크박스·외부 편집기 | `timeline.rs`, `task.rs`, `external_editor.rs`, `ui/agent-tools.js` |
| P10 플로차트 도구 | `ui/diagram.js`, `ui/flowchart.js` |
| P11 문서 탭 | `tabs.rs`, `session.rs`, `watcher.rs`, `ui/tabs.js` |

Rust 파일은 `src-tauri/src/`에 있다. 새 IPC 명령은 `build.rs`, `main.rs`, `capabilities/main.json`, 미리보기 모의 API에 함께 등록한다.
