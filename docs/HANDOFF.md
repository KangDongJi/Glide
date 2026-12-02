# 인계 문서 — md-viewer

- 작성: 2026-12-02 (Claude Code → Codex 인계용)
- 기준 스펙: `SPEC.md` v3.1
- 작업 규칙: `AGENTS.md`

## 1. 현재 상태 요약

| 단계 | 상태 | 근거 |
|---|---|---|
| 기획·설계 | **v3.1 확정** | Codex 검증 3회(`reviews/`) 반영 |
| P1a 셸 검증 | **macOS 완료**, Windows 미검증 | 자체 보고서: 보안 경계 전 항목 통과, 콜드·웜 스타트·한글 경로 통과, 인쇄·테마는 사용자 확인 |
| P1b 뷰어 코어 | **macOS 완료** | `cargo test` 21/21, `scripts/p1b_acceptance.py` 11/11 (2회 연속) |
| P2 편집 | **macOS 완료** (Windows·시스템 클립보드 미검증) | Rust 30/30, `p2_acceptance.py` 12/12, P1b 회귀 11/11 (2026-12-02, GUI 세션) |
| P3a / P3b / P4 / P5 | 미착수 | |

**환경**: Rust 1.100.1, tauri-cli 2.13.0. 의존성: tauri 2.x, comrak 1.2.0, ammonia 4.2.5, notify 8.2 + debouncer-full 0.6, yaml-rust2 0.11.1.

## 2. 구현된 구조 (`src-tauri/src/`)

| 파일 | 역할 | 스펙 |
|---|---|---|
| `main.rs` | Builder, 플러그인(Windows single-instance 첫 등록), 명령 등록, 창 생성(탐색 제한·새 창 차단), `RunEvent::Opened`, 드롭 | §2.2, §8.1 |
| `open_queue.rs` | 모든 열기 요청 → 일회성 요청 ID, 준비 전 대기열, `open://request` | §8.1 |
| `state.rs` | 루트·grant·문서 세션(`text`, `disk_hash`, `info`)·열기 요청 | §2.7 |
| `commands.rs` | `app_ready`, `open_doc(requestId)`, `open_folder`, `open_in_root(rel)`, `open_link(docId, href)`, `pick_open`, `pick_folder`, `open_external`, `print_doc`, `debug_*` | §2.5 |
| `paths.rs` | 기존 파일 해석(루트 안, 링크 탈출 거부), 이미지 MIME | §2.6.3 |
| `protocol.rs` | `mdlocal://localhost/<grant>/<rel>` 이미지 전용 핸들러 | §2.4 |
| `render.rs` | comrak(원문 전체 파싱, frontmatter AST 분리, sourcepos) → ammonia, 골든 테스트 | §2.3, §4.1 |
| `frontmatter.rs` | yaml-rust2, 64KB·깊이16·500항목, 앵커·별칭 거부 | §4.2 |
| `edit.rs`, `save.rs` | 편집 명령, 문서별 저장 큐, 인코딩·교체·복구 사본 | §2.7, §6.1, §6.3 |
| `paste.rs` | RGBA를 PNG로 변환해 문서 옆 assets에 배타 생성 | §6.4 |
| `fileio.rs` | BOM → 엄격 UTF-8 → CP949(추정) → 읽기 전용, 개행 감지, `read_stable` | §6.3, §6.2 |
| `tree.rs` | `ignore` 기반 스캔, 제외 목록, 제목·status | §3.2 |
| `watcher.rs` | 루트 재귀 감시(250ms), 재읽기·재시도·마지막 정상본 유지, 작성 중 감지, 트리 재스캔 | §5.2, §6.2 |
| `anchor.rs` | `similar` 줄 대응표 + `map_line` | §5.3 |

UI(`ui/`): `app.js`(상태·이벤트·SelfTest), `viewer.js`(앵커 캡처/복원, frontmatter 표), `tree.js`(트리·필터·너비 조절), `app.css`(테마·인쇄 여백 20/18mm).

## 3. 다음 작업 (우선순위 순)

### 3.1 P2 편집 구현과 남은 검증 (SPEC §10 P2)

- `Cmd/Ctrl+E`로 CodeMirror 6 분할 편집, 120ms 미리보기, 양방향 스크롤 연동을 사용한다. `Cmd/Ctrl+F`는 포커스에 따라 편집기 또는 본문을 검색한다. 편집기 미니맵은 별도 모듈 의존성이 있어 P4로 이관했다(§12).
- `Cmd/Ctrl+S`는 같은 폴더의 임시 파일을 동기화하고 교체 전 해시를 다시 확인한다. 무편집 저장, CP949 표현 불가 문자, 혼합 개행, UTF-16 변환을 처리한다. `Cmd/Ctrl+Shift+S`는 사용자가 대화상자에서 고른 새 파일로 저장한다.
- 문서·폴더 전환과 창 닫기에 미저장 확인을 연결했다. 충돌 시 디스크본과 편집본의 Diff를 볼 수 있다. 실패 때 만든 UTF-8 복구 사본은 다음 실행에 목록으로 표시한다.
- 실제 파일을 쓰는 Rust 시험과 기존 골든 시험을 포함해 28/28 통과했다. 저장 검사 3·5단계의 외부 쓰기, 무편집 바이트 보존, 배타 생성, 읽기 전용 실패, 복구 사본, 두 PNG의 픽셀, 저장 대기 요청 교체를 확인했다.
- Chromium에서 내장 CM6와 모의 IPC를 연결해 편집·미리보기, 늦은 응답, 전환 취소, 충돌 선택, 커서 위치 보정, 검색과 textarea 폴백을 확인했다. WebKit과 네이티브 IPC를 함께 통과하는지는 별도 검증이 필요하다.
- **2026-12-02 GUI 세션 재검증 결과**: `p2_acceptance.py` **11/11 통과**, `p1b_acceptance.py` 회귀 **11/11 통과**, `cargo test` 28/28.
  - Codex 샌드박스에서 실패한 원인은 앱 문제가 아니라 환경이었다. GUI 세션이 없어 Launch Services 오류 -10827, AppKit 등록 단계 SIGABRT가 났다.
  - **교훈**: GUI 수용 시험은 샌드박스가 아닌 사용자 GUI 세션의 터미널에서 실행한다.
- P2 스크립트는 임시 문서와 복구 폴더만 사용한다. 붙여넣기 시험은 사용자의 클립보드를 보존하기 위해 디버그 RGBA 입력을 사용한다. 시스템 클립보드에서 실제 이미지를 읽는 동작과 Windows의 `ReplaceFileW`·공유 위반 재시도는 실기 확인이 남았다. Windows에서는 디버그 exe를 빌드하고 `python -I scripts/p2_acceptance.py`로 공유 위반 사례까지 실행한다.

### 3.2 그 밖의 남은 항목
- **Windows 실기 검증**(P1a·P1b): 개발 NSIS 설치기, `.md`/`.markdown` 콜드·웜 열기, single-instance 정확히 한 번 전달, `http://mdlocal.localhost` 이미지. macOS에서는 할 수 없다.
- P1b 연속 쓰기 시험은 20초로 돌렸다. 스펙 문구는 2분이다: `python3 -I scripts/p1b_acceptance.py --burst-seconds 120`.
- `SPEC.md` §13의 남은 확인 항목(#2 yaml-rust2 RustSec 재확인, #3 Mermaid 패치 버전, #5 CSP, #8~#12).

## 4. 알려진 함정 (실제로 겪은 것)

| 증상 | 원인 | 해결 |
|---|---|---|
| macOS에서 인쇄가 안 됨 | WKWebView가 `window.print()`를 무시 | 네이티브 `print_doc` 명령 (`WebviewWindow::print`) |
| 연속 변경 시 스크롤이 조금씩 아래로 밀림 | 이전 렌더링의 rAF·300ms 보정 타이머가 DOM에서 빠진 요소로 스크롤 | `viewer.js`의 복원 세대(`generation`)로 이전 보정 무효화 |
| 아이콘 모서리가 흰색 | `qlmanage`가 투명 배경을 보존하지 않음 | `packaging/icon/build-icons.sh`: 흰·검 두 번 렌더링해 알파 복원 |
| 화면 캡처 불가 | 터미널에 화면 기록 권한 없음 | `MDV_SELFTEST` 자체 보고서로 검증 |
| 번들 identifier 경고 | `.app`으로 끝나는 identifier | `dev.mdviewer.desktop` |
| comrak 필드 이름 | 0.35와 1.x가 다름 | 1.2.0 고정 (`header_id_prefix`, `r#unsafe`) |
| YAML 별칭 폭증 | yaml-rust2가 별칭을 복사로 펼침 | 파싱 전 앵커·별칭 거부 |

## 5. 확인된 사실 (재확인 불필요)
- 등록했지만 capability에 없는 명령은 거부된다: `"… not allowed. Permissions associated with this command: allow-…"`.
- `on_new_window(... NewWindowResponse::Deny)`는 Tauri 2.13에 있다. `window.open`은 `null`을 반환한다.
- `open -a <app> <file>`(Finder 열기와 같은 경로)로 콜드 스타트는 `RunEvent::Opened` → 대기열 → `app_ready` 응답, 웜 스타트는 `open://request` 이벤트로 정확히 한 번 전달된다.
- 연속 쓰기 종료 후 최종본 수렴 시간 실측: 0.34~0.45초 (macOS, 디버그 빌드).

## 6. Antigravity 검토(2026-12-02) 후속 과제

`reviews/agy-review.md` (Gemini 4 Neon High). 이번 브랜치 회귀 4건, frontmatter 별칭 우회, 트리 키보드 조작, 소소한 접근성 항목은 수정했다. 아래는 **이전부터 있던 문제로 아직 수정하지 않은 것**이다(우선순위 순).

| 심각도 | 위치 | 문제 | 제안 |
|---|---|---|---|
| ~~높음~~ **해결** | `watcher.rs`, `edit.rs` `resolve_conflict`, `state.rs` | 충돌·"내 변경 유지" 시 외부 파일의 `info`가 편집 세션을 덮어씀 → 저장 거부·인코딩 변질 | `DocSession::observe_disk` + `InfoPolicy`로 해결. 편집 중이거나 keepMine이면 저장 형식 유지, takeDisk·무편집이면 디스크 형식 채택. 단위 테스트 2개 + `p2_acceptance` ⑧ (수정 전 코드에서 실패 재현) |
| ~~중간~~ **해결** | `watcher.rs` `on_events` | 자기 저장 필터 전에 `note_write` 호출 → 빠른 연속 저장 시 "외부에서 작성 중" 오표시 | `process_doc_event`/`recheck_doc_core`로 분리해 실제 외부 변경·외부 쓰기 중으로 확인된 뒤에만 `WritingTracker::record` 호출(`doc_id`별 추적). 단위 테스트 2개 (`deb04c6`) |
| ~~중간~~ **해결** | `watcher.rs` `activate`/`schedule_tree`, `state.rs`, `commands.rs` | 빠른 루트 전환 시 늦게 끝난 스레드가 트리·감시자를 이전 루트로 되돌림 | `Inner::root_gen` + `is_current_root`로 `emit_tree`(`tree_emit` 잠금)·`activate`(`debouncer` 잠금)·`on_events`·`schedule_tree`(`AtomicU64`) 세대 검증. 단위 테스트 2개 (`90d3a81`) |
| ~~중간~~ **해결** | `save.rs` 임시·복구 파일명 | 긴 파일명(한글 약 70자+·ASCII 약 210자+)에서 `ENAMETOOLONG` | 고정 길이 임시 이름(`.mdv-<uuid>.tmp`), 복구 사본 stem UTF-8 경계 100바이트 절단(`SPEC.md` §6.1.1·§6.1.2·§12 반영). 단위 테스트 1개 (`7d8e383`) |
| ~~낮음~~ **해결** | `render.rs` ammonia | `class`/`id` 무제한 허용 (SPEC §2.6.4는 접두사 제한) | 태그별 허용 속성 + `attribute_filter`로 `markdown-alert*`·`language-*`·`anchor`·`footnote-*` 클래스 및 `h-`·`fn-`·`fnref-` id만 허용. 단위 테스트 1개 + 골든 5/5 유지 (`28f33dd`) |
| ~~낮음~~ **해결** | `tauri.conf.json` CSP | `useHttpsScheme=false`인데 `https://mdlocal.localhost` 포함 | `img-src`에서 `https://mdlocal.localhost` 제거 + 설정 불변식 단위 테스트 1개 (`76682ba`) |
| ~~낮음~~ **해결** | `devtools/preview/mock-tauri.js` | `render_preview`·`save_doc` 응답 필드 누락 | `render_preview`에 `frontmatter`, `save_doc`에 증가 `version`·`textInfo` 추가 (`jsc` 검증, `86ff466`) |
| 확인 필요 | `watcher.rs`, `tree.rs` | Windows `\\?\` 정규 경로와 notify 이벤트 경로 비교 | Windows 실기 확인 |
