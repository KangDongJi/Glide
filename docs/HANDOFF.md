# 인계 문서 — md-viewer

- 작성: 2026-12-02 (Claude Code → Codex 인계용)
- 기준 스펙: `SPEC.md` v3.2
- 작업 규칙: `AGENTS.md`

## 1. 현재 상태 요약

| 단계 | 상태 | 근거 |
|---|---|---|
| 기획·설계 | **v3.2 확정** | Codex 검증 4회(`reviews/`) 반영 |
| P1a 셸 검증 | **macOS 완료**, Windows 미검증 | 자체 보고서: 보안 경계 전 항목 통과, 콜드·웜 스타트·한글 경로 통과, 인쇄·테마는 사용자 확인 |
| P1b 뷰어 코어 | **macOS 완료** (2분 연속 쓰기·rename 보강 포함) | `scripts/p1b_acceptance.py` 14/14 통과 (`pkill` 제거) |
| P2 편집 | **macOS 완료** (Windows·시스템 클립보드 미검증) | `p2_acceptance.py` 14/14 통과 (형식만 다른 keepMine·Dirty 삭제→재생성 포함) |
| P3a 렌더링 확장 + 미니맵 스크롤바 | **macOS 완료** (Windows 미검증. 원격 이미지는 Rust 프록시로 결정·구현) | `p3a_acceptance.py` 13/13 통과 (1MB·30다이어그램 입력 지연 `p95=24ms < 50ms`, 캐시 적중 `dom=419ms`, 미니맵 스크롤바 조작 통과, CSP 위반 0건) |
| P3a+ 읽기 화면 다듬기·결함 수정 | **macOS 완료** (Windows 미검증) | `p3a_plus_acceptance.py` 9/9 통과 (초기 스캔 경쟁·하위 폴더 앵커·`--root` 밖 거부 포함, 하드코딩 색 0건, CSP 위반 0건) |
| P3b ERD | **macOS 완료** (Windows 미검증) | `erd.rs` 기대값 표 단위 테스트 + `p3b_acceptance.py` 5/5 통과 (식별 `--`/비식별 `..`·복합 FK 부분 유일·SQLite `STRICT` 반영) |
| A6+ Codex 기획서 검토 반영 | **완료** (§13 #8 원격 이미지는 2026-12-03 Rust 프록시로 결정) | `reviews/codex-review-v3.2.md` ①~⑦ 전부 반영, `cargo test` 71/71, 전체 수용 시험 통과 |
| P4 편의·배포 | **macOS 기능·오프라인·설정/문서·크기 실측 완료** (서명·공증·Windows·편집기 미니맵 남음) | `p4_acceptance.py` 8/8 통과, 릴리스 `.app` `8.43 MiB` (바이너리 `7.71 MiB`), `docs/RELEASE.md` 작성, 전체 회귀 63/63 통과 |
| P5 확장 | **macOS 완료** (Git 기본안 사용자 확인·Windows 미검증) | `p5_acceptance.py` 4/4 통과 (1,000문서·119.1 MiB 초기 구축+검색 `1.30~2.32s < 10s`, 증분 반영 `0.31~0.33s < 1s`, 깨진 링크·백링크·이름 변경 기대 목록 일치, Git HEAD 우측 여백/비저장소 숨김, 단일 HTML 오프라인 보안 누출 0건), `cargo test` 78/78 통과 |

**환경**: Rust 1.100.1, tauri-cli 2.13.0. 의존성: tauri 2.x, comrak 1.2.0, ammonia 4.2.5, notify 8.2 + debouncer-full 0.6, yaml-rust2 0.11.1, sqlparser 0.64.0.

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
| `export.rs` | 다이어그램 `export_file`(SVG/PNG/HTML)·`copy_png`(PNG→RGBA 클립보드)·단일 HTML `prepare_export_html`(로컬 이미지 data URI·KaTeX CSS/woff2 폰트 내장·스크립트/토큰/절대 경로 제거) | §2.5, §4.4, §10 P5 |
| `gitdiff.rs` | 시스템 `git` CLI(셸 금지·고정 인자·루트 검증·3초/2MB 제한) 기반 작업 트리 vs `HEAD` 추가·수정·삭제 블록 계산, `git_doc_diff` 명령 (비저장소·`git` 미설치 조용히 숨김, >2MB·바이너리 생략) | §2.5, §10 P5 ③, §13 #13 |
| `paste.rs` | RGBA를 PNG로 변환해 문서 옆 assets에 배타 생성 | §6.4 |
| `fileio.rs` | BOM → 엄격 UTF-8 → CP949(추정) → 읽기 전용, 개행 감지, `read_stable` | §6.3, §6.2 |
| `tree.rs` | `ignore` 기반 스캔, 제외 목록(`.git` 항상 제외·`.claude`/`.github`/`.cursor` 기본 표시·숨김 폴더 토글), 제목·status | §3.2 |
| `watcher.rs` | 루트 재귀 감시(250ms), 열린 문서 경로 우선 일치·비동기 재검사 대기열·재시도(최초+3회)·작성 중 보정·Missing 해제·트리 재스캔 | §5.2, §6.2 |
| `anchor.rs` | `similar` 줄 대응표 + `changed_ranges`(추가/변경 구분) + `map_line` | §5.3, §5.5 |
| `erd.rs` | `sqlparser 0.64.0` 기반 DDL(PostgreSQL·MySQL·SQLite) → Rust 소유 ERD 모델(식별 `--`/비식별 `..`·복합 FK 부분 유일·SQLite `STRICT`) + `erDiagram` 생성, `ddl_to_erd` 명령 | §4.7 |
| `search.rs` | 병렬 경량 메모리 역색인(문서 단위 2-gram) + 헤딩(`h-…`)·정규화 링크 그래프·백링크·깨진 링크 검사, 감시·저장 증분 갱신(rename 정리 포함), 루트 전환 즉시 폐기, 2MB 초과 본문 제외, `search_workspace`·`cancel_search`·`get_backlinks`·`check_broken_links`·`cancel_link_check` | §3.4, §10 P4·P5 |
| `session.rs` | 최근 파일 20개, 창 크기·위치, 패널 상태, 문서별 스크롤 앵커 저장·복원(전체 경로 비노출), `session_load`·`session_save`·`session_open_recent` | §8.2 |

UI(`ui/`): `app.js`(상태·이벤트·캡처 단축키·본문 폭·메뉴·상태 바·SelfTest), `p4.js`(빠른 열기·전체 검색·이동 히스토리·복수 열기 대기 목록·세션 복원), `p5.js`(우측 링크 패널 백링크·깨진 링크 검사/취소·Git HEAD 우측 여백 표시·단일 HTML 내보내기), `viewer.js`(앵커 캡처/복원, frontmatter 표), `diagram.js`(Mermaid 오류 격리·캐시·Ctrl/Cmd+휠 줌·원본 기준 내보내기·라이트 SVG 내보내기·Mermaid 11.17.x `MermaidAdapter`·작성 중 유예), `erd.js`(직접 `erDiagram` 도구·SQL DDL 토글·검색/이동/강조/상세/미지원 표시), `enhance.js`(코드 블록·KaTeX 요청 시 원문·표 복사·섹션 도구·변경 하이라이트·도착 제목 강조/목차·스크롤바 방식 미니맵·꼬리 추적), `tree.js`(트리·필터·숨김 폴더 토글·우클릭 메뉴·너비 조절), `app.css`(셸/문서 층 테마 토큰·하드코딩 색 0건·본문 폭 3단계 화면/인쇄 공용·인쇄 여백 20/18mm). 내장 라이브러리: `ui/vendor/`(`VENDOR.md`에 버전·SHA-256 기록). 배포 안내: `docs/RELEASE.md`.

## 3. 다음 작업 (우선순위 순)

> **진행 원칙 (2026-12-02 결정)**: MVP는 `SPEC.md` §1~§13의 **P1a~P5**까지다. 기존 스펙 기준 개발을 먼저 끝내고, 추가 개발(P6, `SPEC.md` §14)은 MVP 완료 후 착수한다. 전체 순서는 [`docs/plan-v3.2-additions.md`](plan-v3.2-additions.md) §2(1단계 MVP A1~A8 → 2단계 P6).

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
- **Windows 실기 검증**(P1a·P1b·P2·P3a): 개발 NSIS 설치기, `.md`/`.markdown` 콜드·웜 열기, single-instance 정확히 한 번 전달, `http://mdlocal.localhost` 이미지, WebView2 CSP·Mermaid PNG 내보내기. macOS에서는 할 수 없다.
- ~~P1b 연속 쓰기 2분 시험 및 rename 범위 보강(A3)~~: **완료(macOS)** — `p1b_acceptance.py --burst-seconds 120` 14/14 통과(`app=0.77s`), ④-b/④-c/④-d 추가 및 `watcher.rs` 보정 완료.
- `SPEC.md` §13 확인 항목: #3(Mermaid `11.17.2` 고정)·#5(macOS WKWebView 5개 라이브러리 CSP 위반 0건)·#12(macOS 릴리스 크기 실측: 바이너리 `7.71 MiB`, `.app` `8.43 MiB`) **완료**, #4(편집기 미니맵: npm 없이 CM6 확장 불가 → **결정 필요**)·#8(원격 이미지 허용 방식 → **결정 필요**)·#13(P5 Git 변경 표시 기본안 → **사용자 확인 필요**), #2(`yaml-rust2` RustSec)·#6·#9~#11 남음.
- ~~**P3a 렌더링 확장(A5)**~~ + ~~**미니맵 스크롤바 조작**~~: macOS 구현·검증 **완료**(`p3a_acceptance.py` 13/13, 1MB·30다이어그램 CM6 입력 지연 `p95=24ms < 50ms`·캐시 적중 `dom=419ms` 실측 완료, 미니맵 클릭 가운데 정렬·연속 끌기·휠·긴 문서 슬라이딩·접근성 통과). 남음: Windows 실기, 원격 이미지(§13 #8 결정 후).
- ~~**P3a+ 읽기 화면 다듬기·결함 수정(A5+)**~~: macOS 구현·검증 **완료**(`p3a_plus_acceptance.py` 9/9).
- ~~**P3b ERD(A6)**~~: macOS 구현·검증 **완료**(`p3b_acceptance.py` 5/5).
- ~~**Codex 기획서 검토 반영(A6+)**~~: **완료**(`ed90b84`, `d16427b`). 수용 시험 `pkill` 전면 제거, 형식만 다른 `keepMine` 저장·`Dirty` 삭제→재생성·초기 스캔 감시 선등록·루트 기준 앵커 링크·ERD 식별(`--`)/비식별(`..`)·복합 FK 부분 유일·SQLite `STRICT`·복구/오류 경로 비노출(`RecoveryItem`, `reveal_recovery`)·`is_app_origin` 강화·캡처 단축키·SPEC v3.2 문서 구조 정합화 완료.
- **P4 편의·배포(A7)**: **macOS 기능·오프라인·설정/문서·크기 실측 완료**(`p4_acceptance.py` 8/8, `cargo test` 71/71, 전체 회귀 63/63). 빠른 열기(`Cmd/Ctrl+K`), 전체 검색(`Cmd/Ctrl+Shift+F` + 경량 역색인·증분 갱신·취소·2MB 제외), 이동 히스토리(`Alt+←/→`·`Cmd+[/]`), 복수 열기 대기 목록, 세션 복원(명시 열기 우선), 상태 바 보강, 트리 우클릭 메뉴(`reveal_path`·`create_doc`), 배포 설정(`tauri.conf.json`·`docs/RELEASE.md`) 완료. **남음**: macOS 서명·공증·깨끗한 Mac 첫 실행(자격 증명 필요), Windows 실기 검증(NSIS·단일 인스턴스), 편집기 미니맵(§13 #4 결정 필요).
- **P5 확장(A8)**: **macOS 기능·성능·오프라인 검증 완료**(`p5_acceptance.py` 4/4, `cargo test` 78/78). 역색인 병렬 구축+링크 그래프(1,000문서·119.1 MiB 초기 구축+검색 `1.30~2.32s < 10s`, 증분 반영 `0.31~0.33s < 1s`, 취소·UI 응답 유지), 깨진 링크(없는 파일·없는 앵커 `#h-…`·루트 밖 링크·심볼릭 탈출) 문서별 표시·줄 이동, 백링크·이름 변경 증분 갱신, Git HEAD 변경 우측 여백 표시(기본안, 비저장소 조용히 숨김, 미추적 새 파일, >2MB·바이너리 생략), 단일 HTML 내보내기(로컬 이미지 data URI·정화 Mermaid SVG·KaTeX HTML+CSS/woff2 폰트·라이트 기본·`<script>`/`mdlocal`/grant/절대 경로 0건) 완료.
- **MVP 완료 현황**: **macOS 기준 P1a~P5 전체 기능 구현·검증 완료.** 남은 MVP 항목: **Windows 실기 검증(A1·A2 및 P3~P5 Windows 확인)**, **macOS Developer ID 서명·공증·깨끗한 Mac 첫 실행(인증서 필요)**, **사용자 결정 3건(§13 #4 편집기 미니맵, #8 원격 이미지 허용 방식, #13 Git 변경 표시 기본안 확인)**.
- **UI/UX 검토 취합(2026-12-03)**: Claude·Codex·Antigravity 검토를 `docs/ui-review-2026-12-03.md`에 취합했다(원문 `reviews/codex-ux-review.md`, `reviews/agy-ux-review.md`). **반영**: 단색 주 버튼(그라데이션·로고 글로우·작성 중 펄스 제거), 툴바 15→10개(파일·폴더 열기·인쇄·본문 폭·테마는 문서 메뉴·단축키), 섹션 도구 아이콘화, 표 복사 도구 hover 표시, "꼬리 추적"→"새 내용 따라가기", 대비(라이트 보조 글자 `#666980`, 다크 주 버튼 어두운 글자), `keep-all`, 모서리 8/10px, 충돌 대화상자 버튼 역할 명시("내 변경 유지"가 주 버튼, 버리는 선택은 위험 표시), 이동 취소·실패 시 뒤로/앞으로 기록 유지, `--ok` 미선언 수정. **후속 후보**: 네이티브 메뉴 바, 우측 패널 너비 조절(§3.1 미충족), 메뉴·탭·빠른 열기 키보드 탐색, `window.prompt()` 대체, 빈 화면 최근 문서, 저장 상태 표시 일원화, 열기 대기 목록 취소 처리.
- **MVP 이후 추가 개발**: 2026-12-02 논의한 신규 기능은 `SPEC.md` §14(P6a~P6c)와 이 문서 §7에 있다. 위 남은 결정·Windows 검증 방향 확정 후 착수한다.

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

## 7. MVP 이후 추가 개발 (2026-12-02 논의, `SPEC.md` §14)

> MVP(P1a~P5) 완료 전에는 착수하지 않는다.

배경: 비슷한 데스크톱 Markdown 편집기 ColaMD(`github.com/marswaveai/ColaMD`, Electron·MIT, 에이전트 편집 실시간 반영이 핵심)를 조사하고, md-viewer에 더할 기능을 정리했다. ColaMD의 외부 변경 반영·저장 안전성·복구 사본·CRLF 보존은 이미 SPEC §6.1~6.3이 더 엄격하게 다루므로 제외했다. ColaMD 저장소는 README가 보이는 페이지만 읽었고 코드는 보지 않았다.

**계획·스펙**: 작업 단위·순서·시험은 [`docs/plan-v3.2-additions.md`](plan-v3.2-additions.md), 스펙은 `SPEC.md` §14(본문 §1~§13과 분리). Antigravity 검토(`reviews/agy-plan-v3.2-review.md`, "수정 후 확정")의 지적 사항은 §14에 반영했다. rename 저장은 이미 P1b ③(`os.replace`)에서 시험 중이며, 남은 범위(삭제 후 재생성·Windows·심볼릭 링크)는 MVP 단계에서 보강한다.

**원칙**: 아래 7.2 후보는 착수 전에 `SPEC.md` §14.10에서 먼저 상세화하고 §12에 근거를 남긴다(AGENTS.md).

### 7.1 스펙 작성 완료 (SPEC §14) → MVP 후 구현

| 단계 | 항목 | SPEC | 선행·주의 |
|---|---|---|---|
| P6 선행 | Diff 공통 함수, 문서별 `WritingTracker`, OS 경로 정규화, 같은 바이트 재생성 시 `Missing` 해제 | §14.6 | |
| P6a | 읽기 모드 체크박스 토글 | §14.2 | §14.8 #2 (클릭 가로채기·키보드, WKWebView·WebView2) |
| P6a | 외부 편집기로 해당 줄 열기 | §14.3 | §14.8 #1 (편집기 URL 스킴 실측). JS용 opener 허용 스킴은 늘리지 않음 |
| P6a | 외부 변경 타임라인 | §14.1 | P3a Diff 하이라이트·우측 패널 |
| P6b | 플로차트 도구 | §14.4 | P3b Mermaid 어댑터, §14.8 #3 |
| P6c | 문서 탭 | §14.5 | P4 세션. IPC 규칙·상태 모델이 바뀜(§14.7). P2 수용 시험 ④ 등을 탭 기준으로 다시 작성 |

- 새 명령은 §14.6 표대로 `build.rs`·`main.rs`·`capabilities/main.json`·`devtools/preview/mock-tauri.js` 네 곳에 등록한다.

### 7.2 그 밖의 후보 (SPEC §14.10, 착수 전 상세화)

| 우선 | 항목 | 내용 | 근거·메모 |
|---|---|---|---|
| **높음 → 범위 보강(S)** | 이름 바꾸기(rename) 방식 외부 저장 시험 | 에이전트·vim처럼 임시 파일에 쓰고 `rename`으로 교체할 때 **열린 문서가 다시 읽히는지** 확인. `watcher.rs:120`은 이 이벤트를 트리 재스캔(`structural`)으로 분류하는데, 열린 문서 재읽기 여부는 시험한 적 없음 | ColaMD가 v1.6에서 따로 고친 부분. P1b 기준 ①의 "원자적 교체 저장"과 같은 경로인지 먼저 확인하고, 부족하면 `p1b_acceptance.py`에 사례 추가 |
| 중간 | 서식 있는 복사 | 렌더링된 문서·섹션을 Slack·Google Docs에 서식째 붙여넣기 (`text/html` + `text/plain` 동시) | P3a 섹션 복사(§5.4)에 붙이기 좋음. 복사 HTML은 ammonia 결과 기준 |
| 중간 | 작성 완료 알림 | §5.2 작성 중이 끝나면 OS 알림 또는 탭·제목 배지 | 에이전트 작업을 기다리는 흐름. 알림 플러그인 권한 범위 검토 필요 |
| 중간 | 테마를 독립 CSS 파일로 분리 | 현재 `app.css` 안의 테마를 파일 단위로 나누고 작성 템플릿 제공 | ColaMD는 테마 CSS가 유일한 확장 수단. **사용자 CSS를 받으면** CSP·`url()` 외부 로드 등 §2.4 신뢰 경계 검토가 먼저 |
| 중간 | 본문 폭·글꼴 크기 조절, 집중 모드 | 트리·패널 숨기고 본문만 보기 | 읽기 경험 |
| 낮음 | `==하이라이트==` 문법 | comrak 1.2.0에 `extension.highlight`(→ `<mark>`) **있음 확인**. 설정 1줄 + 골든 테스트(S) | ColaMD 지원 문법 |
| 낮음 | 슬라이드쇼 | `---`로 나눠 발표 | ColaMD v2.5 기능 |
| 낮음 | Word(docx) 내보내기 | 현재는 인쇄 → PDF만 | `export_file`(§2.5) 경로 재사용 |
| 낮음 | 명령 팔레트 | P4 빠른 열기(`Cmd+K`)를 명령 실행까지 확장 | |
| 낮음 | 배포: Homebrew cask, macOS universal 빌드 | §9 배포 단계에서 검토 | ColaMD 배포 방식 |
| 낮음 | README 소개 | "AI 에이전트가 쓰는 문서를 안전하게 지켜보는 뷰어"를 앞세움(SPEC §5) | |

### 7.3 따라 하지 않기로 한 것
- **WYSIWYG 편집**: SPEC §0 비목표. 읽기/편집 분리로 원본 바이트를 지키는 설계를 유지한다.
- **로컬 이미지 `file://` 직접 사용**: `mdlocal://`과 루트 제한(§2.4, §2.6)을 유지한다.
- **탭마다 다른 루트, 여러 창**: grant·감시 모델이 복잡해져 SPEC §14.5 범위 밖.
- **서브그래프 접기, 다른 다이어그램 유형 전용 도구**: SPEC §14.4 범위 밖.
