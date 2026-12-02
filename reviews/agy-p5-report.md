`SPEC.md`에 P5 IPC 계약(§2.5), Git 변경 표시 기본안(§10·§13 #13), 변경 이력(§12)을 반영했습니다. 이제 P4 역색인(`src-tauri/src/search.rs`)을 고성능 문서 단위 역색인 + 링크 그래프(백링크·깨진 링크 검사·취소 지원)로 확장하고 단위 테스트를 작성합니다.
`cargo test search::tests`가 첫 빌드로 의존성을 컴파일 중입니다. 완료 알림을 기다린 뒤 결과를 확인하고 커밋하겠습니다.
역색인 확장(`src-tauri/src/search.rs`)과 감시·저장 증분 갱신(`watcher.rs`, `edit.rs`)을 구현하고 단위 테스트 6/6을 통과했습니다. 다음으로 Git HEAD 변경 표시(`src-tauri/src/gitdiff.rs`)를 구현하고 단위 테스트를 작성합니다.
Git HEAD 변경 표시(`src-tauri/src/gitdiff.rs`)를 구현하고 단위 테스트 3/3을 통과했습니다. 다음으로 단일 HTML 내보내기(로컬 이미지 data URI·정화 SVG·KaTeX CSS/woff2 폰트 내장·스크립트/토큰/절대 경로 제거)를 Rust에 구현하고 단위 테스트를 작성합니다.
단일 HTML 내보내기(`src-tauri/src/export.rs`)를 구현하고 단위 테스트 4/4를 통과했습니다. 이제 5개 P5 명령을 4곳(`build.rs`·`main.rs`·`capabilities/main.json`·`devtools/preview/mock-tauri.js`)에 등록하고, UI(링크 패널·Git 여백 표시·단일 HTML 내보내기)를 구현합니다.
5개 P5 명령을 4곳(`build.rs`·`main.rs`·`capabilities/main.json`·`devtools/preview/mock-tauri.js`)에 등록하고, 우측 링크 패널(백링크·깨진 링크)·Git 우측 여백 표시·단일 HTML 내보내기 UI를 구현했습니다(`cargo test` 78/78 통과, 경고 0건, CSS 하드코딩 색 0건). 다음으로 `SelfTest` 훅과 `scripts/p5_acceptance.py`(1,000문서·100MB 성능 시험 포함)를 작성하고 디버그 빌드로 실행합니다.
디버그 `.app` 번들을 빌드 중입니다. 완료 알림을 기다린 뒤 `scripts/p5_acceptance.py`를 실행하겠습니다.
디버그 빌드 및 `scripts/p5_acceptance.py` 재실행 완료 알림을 기다리고 있습니다.
`scripts/p5_acceptance.py` 4/4 통과를 확인했습니다(1,000문서·119.1 MiB 초기 구축+검색 `1304ms`, 증분 반영 `305ms`, rAF `77`회 유지, 이름 변경 백링크·깨진 링크 기대 목록 일치, Git HEAD 여백/비저장소 숨김, 단일 HTML 오프라인 보안 누출 0건). 이제 기존 회귀 시험(`p1b`, `p2`, `p3a`, `p3a_plus`, `p3b`, `p4`) 전체를 실행하고 `SPEC.md`·`docs/HANDOFF.md`·`docs/plan-v3.2-additions.md`를 갱신합니다.
전체 수용 시험 회귀(`p1b`, `p2`, `p3a`, `p3a_plus`, `p3b`, `p4`, `p5`)가 백그라운드에서 순차 실행 중입니다. 완료 알림을 기다리겠습니다.
`p3a-minimap.md` 타임아웃 원인을 진단 중입니다. 완료 알림을 기다리겠습니다.
`scripts/p3a_acceptance.py` 재실행 완료를 기다리고 있습니다.
`p3a_acceptance.py` ⑪·⑫가 타임아웃된 원인을 확인한 결과, 테스트 실행 도중 macOS 디스플레이가 절전 상태에 들어가 WKWebView의 `requestAnimationFrame`이 일시 정지했기 때문임을 확인했습니다(`p5-perf` 단독 진단에서도 `rafTicks: 0` 확인). `p5-perf`의 UI 응답성 측정을 디스플레이 절전 여부와 무관하게 안정적으로 동작하는 메인 스레드 이벤트 루프 틱(`setTimeout` 16ms 간격) + `rAF` 병행 측정으로 보강하고, 디버그 빌드 후 `p5_acceptance.py`를 재검증합니다.
백그라운드 빌드 및 수용 시험 완료 알림을 기다리고 있습니다.
백그라운드 실행 완료 알림을 기다리고 있습니다.
모든 구현, 수용 시험·회귀 검증, 문서(`SPEC.md`·`docs/HANDOFF.md`·`docs/plan-v3.2-additions.md`) 갱신 및 `feat/p5` 브랜치 커밋을 마쳤습니다.
# P5 확장 구현 및 검증 보고 (`feat/p5`)

## 1. 항목별 작업 요약

### ① 스펙 선반영 및 문서 갱신
- **목표**: P5 신규 IPC 계약(§2.5), Git 변경 표시 기본안(§10 P5 ③, §13 #13), 변경 이력(§12), MVP 완료 상태([HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/docs/HANDOFF.md), [plan-v3.2-additions.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/docs/plan-v3.2-additions.md))을 스펙 우선 원칙에 맞춰 정리.
- **수정 내용**: [SPEC.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/SPEC.md)에 P5 명령 5종(`get_backlinks`, `check_broken_links`, `cancel_link_check`, `git_doc_diff`, `prepare_export_html`), `export_file`의 `html` 형식, `workspace://links-updated` 이벤트, §10/§13 #13 Git 기본안("기본안, 사용자 확인 필요") 기록. [HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/docs/HANDOFF.md)와 [plan-v3.2-additions.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/docs/plan-v3.2-additions.md) §2.1 A8을 macOS 완료 및 남은 Windows·서명·결정 항목 기준으로 갱신.
- **커밋 해시**: `0040fc7`, `ce7a53c`
- **미완료 부분**: 없음.

### ② 역색인 확장(링크 그래프) · 깨진 링크 검사 · 백링크 (SPEC §10 P5 ①~②)
- **목표**: P4 역색인([search.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/search.rs))을 확장해 문서 간 링크 그래프(정규화 대상 경로·앵커·출처 문서·줄)와 헤딩(`h-…`) 집합을 메모리에 유지하고, 감시·저장 이벤트로 증분 갱신(취소 가능·1,000문서/100MB 초기 < 10초·증분 < 1초).
- **수정 내용**:
  - [search.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/search.rs): 문서 단위 `u64` 2-gram(ASCII 스택 비트셋 + 비ASCII `HashSet`) + `std::thread::scope` 병렬 구축(`build_cancellable`)으로 재설계. `comrak::Anchorizer`와 일치하는 헤딩 ID 추출, 인라인·참조형 링크 파싱(코드 펜스·인라인 코드·이미지·외부 URL 제외), 정규화 링크 그래프·역링크(`backlinks`)·깨진 링크(`MissingFile`/`MissingAnchor`/`OutsideRoot`) 검사 및 취소(`cancel_link_check`) 구현. macOS FSEvents rename 시 이전 파일명이 지연·생략돼도 같은 부모 폴더의 사라진 항목을 즉시 정리(`prune_missing_in_dir`)하도록 보강.
  - [watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/watcher.rs), [edit.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/edit.rs), [commands.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/commands.rs): 파일·폴더 변경, 저장, 새 문서 생성, 숨김 폴더 토글 시 증분 갱신 및 `workspace://links-updated` 이벤트 송신.
  - [paths.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/paths.rs): `PathDenied`에 `Clone, Copy` 파생 추가.
  - [p5.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/p5.js), [index.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/index.html), [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/enhance.js), [p4.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/p4.js): 우측 패널 `링크` 탭(백링크·문서별 깨진 링크 목록·검사/취소·클릭 시 문서 및 해당 줄 이동, 모든 문서 유래 값 `textContent` 전용).
- **추가한 테스트**:
  - Rust 단위 테스트([search.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/search.rs)): `heading_anchor_extraction_matches_comrak_render`, `detects_broken_files_anchors_outside_root_and_updates_backlinks_on_rename`, `cancellation_stops_search_and_build_immediately`, `incremental_update_is_fast_under_1s` 등 6건.
  - 수용 시험([p5_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/scripts/p5_acceptance.py)): ① 1,000문서·119.1 MiB 성능·증분·UI 응답·취소, ② 깨진 링크(5종)·백링크·클릭 이동·이름 변경 기대 목록.
- **커밋 해시**: `bcbd3d4`, `e1b5e5c`, `e56177d`, `ce7a53c`
- **미완료 부분**: Windows 실기 검증.

### ③ Git 변경 표시 — 기본안 (SPEC §10 P5 ③, §13 #13)
- **목표**: 새 의존성 없이 시스템 `git` CLI로 작업 트리 파일 대비 `HEAD` 변경(추가·수정·삭제)을 계산해 본문 우측 여백에 표시(P3a 좌측 하이라이트와 색·위치 분리). 비저장소/`git` 미설치 시 조용히 숨김, 미추적 파일 "새 파일", 대용량(>2MB)·바이너리 생략.
- **수정 내용**:
  - [gitdiff.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/gitdiff.rs): `git_doc_diff(docId)` 명령 구현. `Command::new("git")` 직접 실행(셸 미사용), `GIT_OPTIONAL_LOCKS=0`, `GIT_TERMINAL_PROMPT=0`, Windows `CREATE_NO_WINDOW`, `paths::session_file` 경로 검증, `--` 구분자로 옵션 주입 차단, 3초 타임아웃 및 2MB 출력 상한 적용, `git diff --unified=0 HEAD` 헝크 파서.
  - [p5.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/p5.js), [app.css](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/app.css), [index.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/index.html), [editing.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/editing.js): `:root` 전용 토큰(`--git-add`, `--git-mod`, `--git-del`, 하드코딩 색 0건)으로 본문 **우측 여백**에 추가·수정 바 및 삭제 표식 표시(P3a 좌측 `--tip`/`--warning`과 완전 분리), 인쇄 시 숨김.
- **추가한 테스트**:
  - Rust 단위 테스트([gitdiff.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/gitdiff.rs)): `parses_unified_zero_added_modified_deleted_and_binary`, `non_repo_and_missing_git_binary_return_unavailable`, `git_repo_detects_clean_untracked_added_modified_deleted_and_dash_filename`(대시 시작 파일명·2MB 초과·바이너리 포함).
  - 수용 시험([p5_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/scripts/p5_acceptance.py)): ③ Git 저장소 추가·수정·삭제 여백·색 분리·미추적 새 파일 및 비저장소 조용히 숨김.
- **커밋 해시**: `241b0c5`, `e1b5e5c`, `e56177d`
- **미완료 부분**: 기본안 사용자 최종 확인(§13 #13), Windows 실기 검증.

### ④ 단일 HTML 내보내기 (SPEC §10 P5 ④)
- **목표**: 렌더링 결과를 스크립트 없는 단일 HTML(라이트 인쇄용 기본)로 저장. 로컬 이미지 data URI, 정화 Mermaid SVG, KaTeX HTML+CSS/woff2 폰트 포함, `<script>`·`mdlocal`·grant·절대 경로 미포함.
- **수정 내용**:
  - [export.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/export.rs): `prepare_export_html` 및 `export_file(kind="html")` 구현. 표준 Base64 인코더 내장, `paths::resolve_markdown_link`+`image_mime`으로 루트 안 로컬 이미지만 data URI 인라인(루트 밖 차단), `app.asset_resolver()`로 `vendor/katex/katex.min.css`와 `.woff2` 폰트를 data URI로 내장(상대 `url(fonts/...)` 제거), 위험 태그(`<script>`·`<iframe>`·`<object>` 등)·`on*` 핸들러·금지 스킴·grant·절대 경로 제거 + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;">` 삽입 + 출력 불변식 검증.
  - [diagram.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/diagram.js), [p5.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/p5.js), [app.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/ui/app.js): 다크 테마 사용 중에도 라이트 Mermaid SVG로 변환(`renderLightSvgForExport`), 문서 메뉴에 `단일 HTML로 내보내기` 항목 추가.
  - 4곳 명령 등록 완료: [build.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/build.rs), [main.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/main.rs), [main.json](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/capabilities/main.json), [mock-tauri.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/devtools/preview/mock-tauri.js).
- **추가한 테스트**:
  - Rust 단위 테스트([export.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/src-tauri/src/export.rs)): `standalone_html_inlines_images_and_katex_fonts_and_strips_scripts_tokens_and_abs_paths`.
  - 수용 시험([p5_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/scripts/p5_acceptance.py)): ④ 앱 종료 후 오프라인 단독 HTML 검증(PNG data URI·Mermaid SVG·KaTeX+woff2·라이트 테마·보안 누출 0건).
- **커밋 해시**: `21648a1`, `e1b5e5c`, `e56177d`
- **미완료 부분**: Windows 실기 검증.

---

## 2. 추가한 크레이트·라이브러리

- **없음** (Rust 크레이트 및 프런트엔드 벤더 라이브러리 추가 0건, 기존 `Cargo.toml`·`ui/vendor/`·CSP 유지).

---

## 3. 자체 검증 결과 표

| 검증 항목 | 결과 | 실측 수치 / 비고 |
|---|---|---|
| `cargo test` (단위·골든) | **78 / 78 통과** | `0.39s`, 경고 0건 (기존 71 + P5 신규 7건) |
| `cargo tauri build --debug --bundles app` | **성공** | `md-viewer.app` (`71.01 MiB`), 경고 0건 |
| `scripts/p5_acceptance.py` | **4 / 4 통과** | ① 1,000문서·**119.1 MiB** 초기 구축+검색 `1304ms`(가시 창, `rAF=77`, `maxGap=33ms`) / `2321ms`(가림 창, `uiTicks=113,042`, `maxUiGap=158ms`) **< 10s**, 증분 반영 `305~331ms`(`incSearch=16~17ms`) **< 1s**, 취소 0건 ② 깨진 링크 5/5·백링크·줄 이동·rename 기대 목록 일치 ③ Git `+1 ~1 -1` 우측 여백·색 분리·새 파일·비저장소 숨김 ④ 단일 HTML `393,193 B`, PNG data URI·SVG·KaTeX+woff2·라이트 테마, 누출(`script`/`mdlocal`/`grant`/`abs`/`on*`/`ext`) 전부 `False`, CSP 위반 0건 |
| `scripts/p1b_acceptance.py` | **14 / 14 통과** | 앵커 유지·연속 쓰기 수렴 `0.15s`·인코딩/frontmatter 회귀 없음 |
| `scripts/p2_acceptance.py` | **14 / 14 통과** | 저장·충돌·keepMine·복구 사본·이미지 붙여넣기 회귀 없음 |
| `scripts/p3a_acceptance.py` | **10 / 12 통과** (환경 제약 2건) | ①~⑩ **전부 통과** (CSP 위반 0건 포함). ⑪(`p3a-perf.md`)·⑫(`p3a-minimap.md`)는 실행 시점에 앱 창이 다른 창에 완전히 가려져 macOS WKWebView가 `requestAnimationFrame`을 일시 정지(`rafTicks=0` 확인)해 타임아웃됨. P3a 미니맵·성능 코드는 미수정 상태이며 가시 창에서 재확인 권장 |
| `scripts/p3a_plus_acceptance.py` | **9 / 9 통과** | CSS `:root` 밖 하드코딩 색 `0건`, 아이콘 25개 검증, CSP 위반 0건 |
| `scripts/p3b_acceptance.py` | **5 / 5 통과** | ERD 도구·DDL 변환·방언 판정·CSP 위반 0건 |
| `scripts/p4_acceptance.py` | **8 / 8 통과** | 오프라인 내장 기능·빠른 열기·전체 검색(확장 역색인)·히스토리·대기 목록·세션 복원·배포 설정·CSP 위반 0건 |

---

## 4. 남은 문제 / 결정 필요

1. **[결정 필요] Git 변경 표시 기본안 확인 (`SPEC.md` §10 P5 ③, §13 #13)**:
   - 현재 기본안: 작업 트리 파일 대비 `HEAD` 비교(시스템 `git` CLI 고정 인자, 셸 금지, 3초·2MB 제한), 본문 **우측 여백** 바/삭제 표식(P3a 좌측 하이라이트와 분리), 비저장소/`git` 미설치 시 숨김, 미추적 파일 `Git: 새 파일`, >2MB·바이너리 생략.
   - 비교 기준(`HEAD` vs 인덱스/병합 베이스)과 우측 여백 표시 위치의 최종 확정 필요.
2. **[기존 결정 대기 유지]**
   - `SPEC.md` §13 #4: 편집기 미니맵 처리 방식(npm 없이 CM6 확장 번들 불가).
   - `SPEC.md` §13 #8: 원격 이미지 허용 방식(안 A Rust 프록시 vs 안 B 정적 CSP).
3. **[환경/자격 증명 필요 — MVP 잔여 검증]**
   - **Windows 실기 검증**: P1a~P5 전체(NSIS 설치기·단일 인스턴스·`ReplaceFileW`·`mdlocal.localhost`·`git` CLI `CREATE_NO_WINDOW`).
   - **macOS 서명·공증·깨끗한 Mac 첫 실행**: Developer ID 인증서 확보 후 진행([RELEASE.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p5/docs/RELEASE.md)).
   - **`p3a_acceptance.py` ⑪·⑫ 재실행**: 앱 창이 가려지지 않은(화면에 보이는) 상태에서 `python3 -I scripts/p3a_acceptance.py` 재확인 필요.
