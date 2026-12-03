# 개발 인계와 검증 상태

기능·IPC·파일 처리의 기준은 [스펙](../SPEC.md), 단계 순서는 [로드맵](ROADMAP.md), 설치기·서명 절차는 [배포 안내](RELEASE.md)에 있다.

## 구현 및 검증 상태

2026-12-03 `main`의 [병합 커밋 `560fdc6`](https://github.com/KangDongJi/md-viewer/commit/560fdc6265f35280f6529f597041a74f05ac7f50)에 P01~P11과 네이티브 메뉴가 반영돼 있다. 아래는 병합 커밋과 파일 내용이 같은 통합본 `0112aa5`의 Windows 디버그 빌드 결과다.

| 시험 | 결과 | 확인 범위 |
|---|---|---|
| Rust 단위 시험 | 90개 통과, 네트워크 시험 1개 제외 | 렌더링 골든, 저장·충돌, P09 단위 로직, P11 배경 탭 감시 |
| P02 뷰어 코어 | 14/14 | 기본 20초 연속 쓰기, 스크롤 앵커와 최종본 수렴 |
| P03 편집 | 15/15 | 인코딩·저장·충돌·복구, 늦은 탭 저장 응답 분리 |
| P07 편의·배포 | 10/10 | 메뉴 이벤트, 빠른 열기·검색, 다른 루트 요청 대기, 패널 세션 복원 |
| P11 문서 탭 | 9/9 | 탭 전환 뒤 편집본·미리보기·실행 취소, 중복 열기, 탭 순서·활성 탭 복원, 메뉴 이벤트로 탭 닫기 |

## 남은 수용·실기 검증

| 단계 | 확인 범위 |
|---|---|
| P09 에이전트 문서 도구 | 외부 변경 기록 묶음과 Diff·복원, 체크박스 실제 조작·동시 쓰기, 외부 편집기 URL을 플랫폼별로 확인 |
| P10 플로차트 도구 | [시험 문서](../fixtures/p10/flowchart.md)로 그래프 판정·원문 이동·여러 블록 격리 확인, 노드 200개에서 강조 반응 실측 |
| P11 문서 탭 | [전체 수용 기준](../SPEC.md#149-완료-기준)의 추가 시나리오, 20탭 전환·일괄 외부 갱신, 5MB 초과 편집 상태, macOS `Cmd+W` 실기 확인 |

## UI 구조 개선 (2026-12-03)

- 문서·트리 메뉴, 우측 탭, 빠른 열기와 전체 검색을 키보드로 탐색할 수 있다. 우측 패널 너비는 드래그 또는 방향키로 조절하고 세션에서 복원한다.
- 트리 메뉴의 새 문서는 앱 대화상자에서 입력하며 파일 관리자 이름은 OS에 맞춰 표시한다. 빈 화면은 최근 문서와 폴더의 로딩·문서 없음 상태를 표시한다. 저장 상태는 제목 옆, 실패 상세는 본문 상단에 표시한다.
- 기존 IPC의 `rightWidth`·`rootGen` 필드에 맞춰 미리보기도 갱신했다.
- Windows 디버그 앱 수용 시험(검증 당시 작업 트리): `p1b` 14/14(기본 20초 연속 쓰기), `p2` 15/15, `p3a_plus` 9/9, `p4` 9/9(열기 대기 목록 추가 시험 포함). `p3a` ⑪·⑫는 기준 빌드에서도 실패한 항목으로 이번 회귀 판정에서 제외했다.
- Chromium 디자인 미리보기에서 라이트·다크 화면, 키보드 탐색과 포커스 복귀, 우측 패널 드래그·세션 복원, 최근 문서와 폴더 상태, 새 문서 생성·취소, 저장 실패·재시도를 확인했다. 기본 8766 포트 접속이 시간 초과되어 같은 서버를 임시 루프백 포트에서 실행했다.

### 네이티브 메뉴 후속 (2026-12-03)

- [SPEC §3.1](../SPEC.md#31-3단-레이아웃)의 파일·편집·보기 메뉴와 기존 열기·편집·미저장 확인 경로를 연결했다. Windows 실제 창에서 메뉴·단축키 표시 및 문서가 없을 때 저장·인쇄·찾기 비활성화를 확인했다.
- Windows 디버그 수용 시험 P07 10/10. 메뉴 이벤트로 빠른 열기를 열고, 입력에 포커스를 유지한 채 방향키로 선택했다. 읽기·CM6 편집 모드의 찾기 분기와 우측 패널 `232→248px` 조절·재시작 복원도 확인했다.
- P09~P11 통합 전 네이티브 메뉴 빌드에서 Rust 82개 통과·1개 제외, P02 기본 20초 시험 14/14, P03 15/15, P05 9/9를 확인했다. 메뉴 가속키 직접 입력·미저장 창 닫기와 macOS 시스템 메뉴 실기는 추가 확인이 필요하다.

## 플랫폼 검증 범위

| 검증 대상 | 확인할 항목 |
|---|---|
| macOS 디버그 앱 | P04 수용 시험의 대형 문서 초기 로드·편집 응답성과 미니맵 스크롤바 조작 |
| macOS 배포 | Developer ID 서명·공증·스테이플, Gatekeeper가 켜진 새 환경에서 최초 설치·실행, Markdown 파일 연결 |
| Windows 설치와 시작 | 이전 x64 미서명 릴리스의 설치·제거, `.md` 콜드·`.markdown` 웜 시작, 미저장 확인의 취소·저장 통과. 현재 통합본의 설치·실행 재검증 필요 |
| Windows 렌더링 | 대형 문서의 편집 입력·외부 변경 반영 지연, 인쇄·PDF |
| Windows 저장·감시 | 2분 연속 쓰기 뒤 앵커와 최종본 수렴, 경로 재확인 API와 ACL 보존 확인 |
| 시스템 클립보드 | 실제 OS 클립보드 이미지에서 PNG 저장과 Markdown 링크 삽입까지 확인 |

시스템 클립보드 확인은 디버그 RGBA 입력을 쓰는 자동 시험과 구분한다. 플랫폼별 완료 기준은 [SPEC §10](../SPEC.md#10-구현-단계와-완료-기준)과 [남은 검증](../SPEC.md#13-남은-검증)에 있다.

### Windows 재검증 (2026-12-03)

P09~P11 통합 전 x64 디버그·릴리스의 검증 기록이다. 당시 Rust 단위 시험은 82개 통과, 1개 제외였다.

| 단계 | 결과 |
|---|---|
| P02 | 2분 쓰기 시험은 12/14, 추적을 켠 재시험은 11/14였다. 두 번 모두 앵커는 유지됐고 최종본 수렴·작성 중 해제는 실패했다. 첫 시험의 디스크 마지막 줄은 1065였고 실패 시 보고서에서 읽은 줄은 899였다. 재시험 보고서에서 Rust 이벤트 시각→JS 수신은 최대 `9.399초`, 같은 이벤트의 JS 수신→DOM 반영은 `37ms`였다. 재시험 중 CP949 보고서가 누락됐으나 파일 단독 콜드 실행에서는 `CP949`·`CRLF` 표시를 확인했다. |
| P03 | 15/15. 자체 보고서를 수신했고 Windows 공유 위반 복구까지 통과했다. |
| P04 | 11/13. 미니맵·CSP·Mermaid PNG 통과. 대형 문서 편집 입력 `p95=80.4ms`, 외부 변경 종단 간 `1,166ms`로 기준 미달. 캐시 30/30, UI 반영 `206ms`, 쓰기 종료→Rust 이벤트 `675ms`. |
| P01·P07 릴리스 | 미서명 x64 NSIS 임시 설치. 등록된 파일 연결로 한글·공백 경로의 `.md` 콜드 열기와 `.markdown` 웜 열기를 확인했다. 두 번째 실행은 기존 창으로 전달됐다. 미저장 확인에서 취소하면 편집본을 유지했고, 재시도에서 저장을 누르면 디스크에 반영한 뒤 새 문서를 열었다. 제거 후 기존 연결과 앱 세션을 복원했다. |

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
| 네이티브 메뉴 | `native_menu.rs`, `ui/app.js`, `ui/editing.js` |
| 로컬·원격 이미지, 렌더링 | `protocol.rs`, `remote.rs`, `render.rs`, `frontmatter.rs` |
| 편집·충돌·저장·복구 | `state.rs`, `edit.rs`, `save.rs`, `fileio.rs`, `paste.rs` |
| 트리·감시·스크롤 앵커 | `tree.rs`, `watcher.rs`, `anchor.rs`, `ui/tree.js`, `ui/viewer.js` |
| 검색·링크·세션 | `search.rs`, `session.rs`, `ui/p4.js`, `ui/p5.js` |
| 다이어그램·Git 변경·내보내기 | `erd.rs`, `gitdiff.rs`, `export.rs`, `ui/diagram.js`, `ui/erd.js` |
| P09 변경 기록·체크박스·외부 편집기 | `timeline.rs`, `task.rs`, `external_editor.rs`, `ui/agent-tools.js` |
| P10 플로차트 도구 | `ui/diagram.js`, `ui/flowchart.js` |
| P11 문서 탭 | `tabs.rs`, `session.rs`, `watcher.rs`, `ui/tabs.js` |

Rust 파일은 `src-tauri/src/`에 있다. 새 IPC 명령은 `build.rs`, `main.rs`, `capabilities/main.json`, 미리보기 모의 API에 함께 등록한다.
