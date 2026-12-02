P3a+ Rust 결함 수정(커밋 `7996c72`)과 읽기 화면 다듬기 UI 구현 및 `scripts/p3a_plus_acceptance.py` 작성을 마쳤고, 현재 디버그 `.app` 빌드가 진행 중입니다. 빌드가 완료되면 P3a+ 수용 시험과 기존 P1b·P2·P3a 회귀 시험을 실행하겠습니다.
1단계 P3a+ 검증(단위 테스트, 디버그 `.app` 재빌드, `p3a_plus_acceptance.py` 및 기존 `p3a`·`p2`·`p1b` 회귀 시험)을 실행 중입니다. 완료 알림이 오면 결과를 확인하고 1단계 커밋 후 2단계(P3b ERD)로 넘어가겠습니다.
`p3a_plus_acceptance.py`는 **8/8 전체 통과**했습니다. 현재 `p3a`·`p2`·`p1b` 회귀 시험이 실행 중이며, 완료되면 결과를 확인하겠습니다.
2단계 P3b Rust 백엔드(`src-tauri/src/erd.rs`, `sqlparser 0.64.0`, `ddl_to_erd` 4곳 등록 및 완료 기준 ①~⑧ 기대값 표 테스트)를 작성했고, 현재 컴파일 및 단위 테스트를 실행 중입니다. 완료 알림이 오면 결과를 확인하겠습니다.
2단계 P3b ERD UI(`ui/erd.js`), `diagram.js` Mermaid 11.x 어댑터, ` ```sql ` "ERD로 보기" 토글 및 `scripts/p3b_acceptance.py` 작성을 마쳤고, 현재 디버그 `.app` 빌드와 P3b 수용 시험을 실행 중입니다. 완료되면 결과를 확인하고 전체 회귀 시험을 돌리겠습니다.
`p3b_acceptance.py` **5/5 전체 통과**를 확인했습니다(Mermaid 11.17.2 통합 ER 렌더러 어댑터 반영). 현재 전체 최종 검증(`cargo test` + `p3b`·`p3a_plus`·`p3a`·`p2`·`p1b` 수용 시험)을 실행 중입니다. 완료 알림이 오면 결과를 확인하고 커밋 및 문서 갱신을 진행하겠습니다.
`feat/p3a-plus-p3b` 브랜치에서 **1단계 P3a+ 읽기 화면 다듬기·결함 수정**과 **2단계 P3b ERD** 구현 및 검증을 순서대로 마쳤습니다.

---

## 1. 단계·항목별 작업 결과

### 1단계: P3a+ 읽기 화면 다듬기·결함 수정 (`SPEC.md` §10 P3a+ ①~⑧)

| 항목 | 목표 / 원인 | 수정 내용 | 추가한 테스트 | 커밋 | 미완료 |
|---|---|---|---|---|---|
| **숨김 폴더 감시·트리 정책 (§3.2, §6.2, ①)** | `watcher.rs`가 `tree::is_excluded`를 열린 문서 일치 검사보다 먼저 수행해 `.claude/`·`.github/`·`.cursor/`·숨김 폴더 안 열린 문서의 외부 변경이 무시되고, 트리에서 모든 숨김 폴더가 제외됨 | - [watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/watcher.rs): `classify_event_paths` 분리 — `.git/` 항상 제외 → **열린 문서 경로 일치 최우선 검사** → `is_excluded_with_hidden` 적용<br>- [tree.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/tree.rs): `VISIBLE_HIDDEN_DIRS`(`.claude`·`.github`·`.cursor`) 기본 표시, `scan_with_options(root, show_hidden)` 및 `is_in_git_dir` 추가<br>- `set_show_hidden` 명령 4곳 등록([commands.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/commands.rs), [build.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/build.rs), [main.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/main.rs), [main.json](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/capabilities/main.json), [mock-tauri.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/devtools/preview/mock-tauri.js))<br>- [tree.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/tree.js), [index.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/index.html): "숨김 폴더 표시" 토글(`#btnHiddenDirs`, `Cmd/Ctrl+Shift+.`, `localStorage` 저장) | `tree::tests::visible_hidden_dirs_appear_by_default_and_git_is_always_excluded`<br>`watcher::tests::hidden_folder_open_doc_is_watched_and_git_is_always_excluded`<br>[p3a_plus_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3a_plus_acceptance.py) ① | `7996c72`, `2b5edca` | Windows 실기 확인 |
| **CLI `--root <dir>` 해석 (§8.2, ③)** | `open_queue.rs`가 `-`로 시작하는 인수를 모두 건너뛰어 `--root` 뒤의 `<dir>`이 문서 대상으로 열림 | - [open_queue.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/open_queue.rs): `parse_args`로 `--root <dir>` / `--root=<dir>` / `--` 분리, 파일 없이 `--root <dir>`만 주어지면 폴더 요청으로 등록<br>- [state.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/state.rs), [commands.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/commands.rs): `OpenGrant { path, root }` 일회성 부여 유지 + `load_with_root`에서 명시 루트 검증 후 적용 | `open_queue::tests::parses_root_flag_before_and_after_target`<br>`open_queue::tests::root_only_does_not_become_document_target`<br>`open_queue::tests::ignores_unknown_flags_and_handles_dangling_root`<br>`state::tests::open_grant_with_explicit_root_is_one_time`<br>[p3a_plus_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3a_plus_acceptance.py) ③ | `7996c72`, `2b5edca` | Windows 실기 확인 |
| **상대 `.md` 링크 `#fragment` 이동 (§6.4, ②)** | `app.js`가 `href.split('#')`로 프래그먼트를 버려 `other.md#h-slug` 이동 시 대상 제목으로 스크롤하지 못함 | - [app.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/app.js): `openLink(relPath, fragment)`로 프래그먼트 유지, 새 문서 렌더링 직후 및 다이어그램 완료 후 `Enhance.navigateToFragment` 호출(`h-` 접두사 보완·URI 디코드·접힌 섹션 펼침 포함) | [p3a_plus_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3a_plus_acceptance.py) ② | `2b5edca` | 없음 |
| **도착 제목 강조·목차 현재 제목 (§5.3 비충돌, ④)** | 목차·앵커 사용자 이동 후 도착 지점이 불명확하고, 최상단에서 목차 활성 항목이 비어 있었음 | - [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/enhance.js): `navigateToHeading` / `navigateToFragment`에서 사용자 이동 시에만 `.heading-arrived` 강조(1.8초) 및 `aria-current="location"` 갱신(§5.3 `Viewer.restoreAnchor`와 완전 분리). 한글 제목 포함 `updateTocSpy` 개선 | [p3a_plus_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3a_plus_acceptance.py) ④ | `2b5edca` | 없음 |
| **Mermaid 휠 분리·KaTeX/Mermaid 요청 시 원문 (⑤)** | `svg-pan-zoom` 기본 휠 확대가 페이지 스크롤을 가로채고, KaTeX 원문 보기 요청 수단이 없었음 | - [diagram.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/diagram.js): 인라인 `mouseWheelZoomEnabled: false`, `Ctrl/Cmd+휠`일 때만 `preventDefault` + `zoomAtPointBy` 확대·축소<br>- [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/enhance.js): KaTeX 렌더링 기본 숨김, 더블클릭 요청 시에만 원문 토글(`textContent`) | [p3a_plus_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3a_plus_acceptance.py) ⑤ | `2b5edca` | 없음 |
| **본문 폭 3단계·테마 변수·UI 규칙 (§6.5, ⑥~⑧)** | 화면/인쇄 폭 규칙 불일치, `app.css`·`diagram.js` 하드코딩 색 혼재, 일부 문자 아이콘(`↑`/`↓`/`▾`/`+`/`−`)·22px 버튼·메뉴 경로 부재 | - [app.css](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/app.css): `--doc-max-w`(640/780/1080px, 화면·`@media print` 공용, `localStorage` 저장), 셸(`--shell-*`)/문서(`--doc-*`) 층 분리 및 `:root` 밖 **하드코딩 색 0건**, 본문 가로선 `1px` 통일, `CSS.highlights` 검색 일치 색(`--doc-find-match`/`--doc-find-current`)<br>- [index.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/index.html), [app.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/app.js), [editing.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/editing.js): 균일 선 굵기(`--icon-stroke: 1.75`) SVG 통일, 누름 영역 `24×24` 이상, `aria-label`, 페이드 없는 툴팁/호버, 문서 동작 메뉴(`#btnMenu`·`#appMenu`)·단축키 경로 추가. 상태 바·읽기\|편집 전환 유지 | [p3a_plus_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3a_plus_acceptance.py) ⑥~⑧ (CSS 정적 감사 포함) | `2b5edca` | Windows 실기 확인 |

### 2단계: P3b ERD (`SPEC.md` §4.7, §10 P3b ①~⑨)

| 항목 | 목표 / 원인 | 수정 내용 | 추가한 테스트 | 커밋 | 미완료 |
|---|---|---|---|---|---|
| **Rust 소유 ERD 모델 및 `ddl_to_erd` 명령 (①~⑧)** | PostgreSQL·MySQL·SQLite DDL을 Rust에서 해석해 식별자 원문·복합 FK·방언별 카디널리티·미지원 구문을 보존한 ERD 모델과 `erDiagram` 생성 필요 | - [erd.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/erd.rs): `ErdResult`/`ErdTable`/`ErdColumn`/`ErdRelation`/`ErdUnsupported` 구현, `sqlparser 0.64.0` 기반 파싱(문장별 폴백으로 미지원 구문 수집), 한글·인용·스키마 원문 보존 및 안전 별칭(`T1`, `T2`…), 복합 FK 1관계, 자기참조·다중 FK, `ALTER TABLE`/`CREATE UNIQUE INDEX`/`COMMENT ON COLUMN`, 카디널리티 규칙(§4.7 표 및 SQLite PK NULL 허용 방언별 판정)<br>- `ddl_to_erd` 4곳 등록([build.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/build.rs), [main.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/main.rs), [main.json](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/capabilities/main.json), [mock-tauri.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/devtools/preview/mock-tauri.js)) | `erd::tests::expectation_table_p3b_criteria_1_to_8` 외 6개 단위 테스트(총 7개) | `35a3208` | Windows 실기 확인 |
| **ERD UI · Mermaid 11.17.x 어댑터 · SQL 토글 (⑨)** | 첫 줄 `erDiagram` 블록에 인터랙티브 ERD 도구, `CREATE TABLE` 포함 `sql` 블록에 "ERD로 보기" 토글 필요. Mermaid 11.17.2 통합 ER 렌더러는 `<diagramId>-entity-<name>-<idx>` DOM 구조를 사용함 | - [diagram.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/diagram.js): `MermaidAdapter`(`11.17.x` 통합 + 레거시 호환) 격리 구현. 정규화 키 충돌·중복 매칭·끝점 모호성 탐지 시 `ok: false` 반환해 강조만 비활성화<br>- [erd.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/erd.js): 테이블·컬럼 검색, 이동(`panBy`), 연관 강조, 컬럼 상세(PK/FK/UK/NN·설명·관계·미지원 구문), 화면 맞춤, 저장, `erDiagram` 복사, 오류 시 상태 초기화, 모든 문서 유래 값 `textContent` 전용<br>- [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/enhance.js), [app.css](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/app.css), [index.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/ui/index.html): `sql` 블록 `CREATE TABLE` 감지 시 "ERD로 보기" 토글 + 방언 선택(자동/PostgreSQL/MySQL/SQLite), P3a 디자인 토큰 재사용(하드코딩 색 0건 유지) | [p3b_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/scripts/p3b_acceptance.py) ①~⑤ | `56f8872` | Windows 실기 확인 |
| **문서 갱신** | 로드맵 및 작업 계획 진행 상태 최신화 | - [HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/docs/HANDOFF.md), [plan-v3.2-additions.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/docs/plan-v3.2-additions.md) §2.1 A5+·A6 완료 반영 | — | `187ecb7` | 없음 |

---

## 2. 추가한 크레이트·라이브러리

| 구분 | 이름 | 버전 | 라이선스 | 추가 이유 |
|---|---|---|---|---|
| Rust 크레이트 | `sqlparser` | `0.64.0` | Apache-2.0 | SPEC §1.1·§4.7의 PostgreSQL·MySQL·SQLite SQL DDL 구문 파싱 및 AST 추출(의미·카디널리티·식별자 판정은 [erd.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3/src-tauri/src/erd.rs)에서 직접 수행) |
| 프런트엔드 라이브러리 | 없음 | — | — | 기존 내장 `mermaid 11.17.2`, `svg-pan-zoom 3.6.2` 재사용. CSP 변경 없음 |

---

## 3. 자체 검증 결과 표 (macOS 디버그 `.app`)

| 검증 항목 | 명령 | 결과 | 주요 수치 / 근거 |
|---|---|---|---|
| Rust 단위·골든 테스트 | `cd src-tauri && cargo test` | **58/58 통과** | 경고 0건, P3a+ 6개 + P3b 7개 신규 테스트 포함, 골든 5/5 유지 |
| 디버그 번들 빌드 | `cd src-tauri && cargo tauri build --debug --bundles app` | **통과** | 경고 0건, `md-viewer.app` 생성 |
| P3a+ 수용 시험 | `python3 -I scripts/p3a_plus_acceptance.py` | **8/8 통과** | ①~⑧ 전체 통과, CSS 하드코딩 색 `0건`, 아이콘 버튼 21개 `badHit=[]`, 메뉴 13항목, CSP 위반 `0건` |
| P3b ERD 수용 시험 | `python3 -I scripts/p3b_acceptance.py` | **5/5 통과** | 직접 `erDiagram` 도구, ⑨ 모호 매핑 시 강조만 꺼짐, 한글·복합FK·자기참조·다중FK·미지원 표시, PG(`\|\|--o\|`) vs SQLite(`\|o--o\|`), CSP 위반 `0건` |
| P3a 회귀 시험 | `python3 -I scripts/p3a_acceptance.py` | **11/11 통과** | 1MB·30다이어그램 캐시 적중 `30/30`, `dom=404ms`, `wall=843ms`, CSP 위반 `0건` |
| P2 회귀 시험 | `python3 -I scripts/p2_acceptance.py` | **12/12 통과** | 저장·인코딩·충돌·복구·이미지 붙여넣기 회귀 없음 |
| P1b 회귀 시험 | `python3 -I scripts/p1b_acceptance.py` | **14/14 통과** | 앵커 유지·연속 쓰기 수렴(`0.17s`)·rename·Missing 해제 회귀 없음 |

---

## 4. 남은 문제 / 결정 필요

- **Windows 실기 검증 (환경 제약)**: macOS 환경이므로 Windows WebView2·NSIS·`\\?\` 경로·단일 인스턴스(`--root` 포함) 실기 확인은 남아 있습니다.
- **결정 필요 (기존 유지, SPEC §13 #8)**: 원격 이미지 허용 방식(Rust 프록시 vs CSP)은 아직 결정 전이므로 이번 작업에서 구현하지 않았습니다.
- **소소한 참고**: `devtools/preview/mock-tauri.js`의 `ddl_to_erd` 모의 응답은 브라우저 디자인 미리보기용 고정 샘플을 반환합니다(실제 앱은 Rust `sqlparser 0.64.0`으로 실시간 변환).
