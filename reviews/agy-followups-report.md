`p1b_acceptance.py` 수용 시험이 실행 중입니다(①~③ 통과, ④ 연속 쓰기 진행 중). 완료되면 바로 `p2_acceptance.py`를 이어서 실행하겠습니다.
`fix/review-followups` 브랜치에서 [HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/docs/HANDOFF.md) §6의 미해결 항목 6건을 모두 수정·검증하고 항목별 커밋 및 문서 갱신을 완료했습니다.

---

## 1. 항목별 수정 내역

### 1) `watcher.rs` `on_events`: 자기 저장 시 "외부에서 작성 중" 오표시 (`deb04c6`)
- **원인**: [watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/watcher.rs)의 `on_events`가 `recheck_doc`의 자기 저장·무변경 필터보다 먼저 `note_write`를 호출해, 사용자가 3초 내 3회 이상 저장하면 "외부에서 작성 중" 배지가 켜졌습니다. 또한 `WritingTracker`가 `doc_id`를 구분하지 않아 문서 전환 직후 이전 문서의 쓰기 이력이 섞일 수 있었습니다.
- **수정 내용**:
  - 재검사 핵심 로직을 `RecheckOutcome` / `recheck_doc_core` / `process_doc_event`로 분리해, 실제 외부 변경(`Changed`)이나 외부 연속 쓰기 중(`WritingInProgress`)으로 판별된 뒤에만 `WritingTracker::record`를 호출하도록 변경했습니다.
  - `WritingTracker`에 `doc_id`를 추가해 문서가 바뀌면 이전 이력을 초기화하고, 유휴 해제 스레드도 `doc_id` 불일치 시 종료하도록 했습니다.
- **추가한 테스트** (수정 전 실패 재현 후 통과):
  - `watcher::tests::rapid_self_saves_do_not_trigger_external_writing_badge`
  - `watcher::tests::rapid_external_writes_activate_writing_badge`
- **커밋**: `deb04c6`

### 2) `watcher.rs` `activate`/`schedule_tree`: 빠른 루트 전환 시 트리·감시자 역전 (`90d3a81`)
- **원인**: [watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/watcher.rs)의 `activate`와 `schedule_tree`가 백그라운드 스레드에서 `emit_tree`·`debouncer` 교체를 수행하면서 현재 활성 루트 세대를 확인하지 않아, 큰 폴더 A → 작은 폴더 B(또는 A → B → A)로 빠르게 전환 시 늦게 끝난 A 스레드가 B의 트리와 감시자를 되돌릴 수 있었습니다. 또한 단일 `AtomicBool`(`tree_pending`) 때문에 이전 루트의 500ms 대기 타이머가 새 루트의 트리 갱신 예약을 막는 문제가 있었습니다.
- **수정 내용**:
  - [state.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/state.rs)의 `Inner`에 단조 증가하는 `root_gen: u64`와 `is_current_root(root, gen)`를 추가하고 [commands.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/commands.rs)에서 `activate`/`emit_tree`에 전달했습니다.
  - `apply_tree`가 스캔 전과 `WatchState::tree_emit` 잠금 안에서 현재 세대를 재확인하도록 하고, `install_debouncer`가 `debouncer` 잠금 안에서 감시자 시작 전후로 현재 세대를 확인하도록 했습니다.
  - `schedule_tree`의 중복 예약 상태를 `AtomicU64`(`tree_pending_gen`)로 바꿔 새 세대 예약이 이전 세대에 막히지 않도록 했습니다.
- **추가한 테스트** (수정 전 실패 재현 후 통과):
  - `watcher::tests::stale_root_thread_does_not_overwrite_newer_tree_or_watcher` (A→B, A→B→A, 스캔 도중 전환 포함)
  - `watcher::tests::tree_schedule_for_new_root_is_not_blocked_by_previous_root`
- **커밋**: `90d3a81`

### 3) `save.rs`: 긴 파일명에서 임시·복구 파일명 255바이트 초과 (`7d8e383`)
- **원인**: [save.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/save.rs)가 `.{원본명}.mdv-{uuid}.tmp`(+46바이트)와 `{stem}-{doc_id}.md`를 원본 길이 제한 없이 생성해, 긴 파일명(한글 약 70자 또는 ASCII 약 210자 초과)에서 `ENAMETOOLONG`으로 저장·복구가 실패했습니다.
- **수정 내용**:
  - 스펙 기준 원칙에 따라 [SPEC.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/SPEC.md) §6.1.1·§6.1.2·§12를 먼저 갱신했습니다.
  - `temp_path`가 고정 길이 `.mdv-{uuid}.tmp`(45바이트)를 생성하도록 변경했습니다(Windows 백업 `.bak`도 동일하게 45바이트).
  - `truncate_utf8_bytes`를 추가해 복구 사본 `stem`을 UTF-8 문자 경계를 지켜 100바이트 이하로 절단했습니다.
- **추가한 테스트** (수정 전 `File name too long (os error 63)` 재현 후 통과):
  - `save::tests::long_filename_saves_and_recovers_within_255_bytes` (ASCII 220자·한글 80자 저장/복구 및 3·4바이트 UTF-8 경계 절단 검증)
- **커밋**: `7d8e383`

### 4) `render.rs`: ammonia `class`/`id` 허용 범위 제한 (`28f33dd`)
- **원인**: [render.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/render.rs)의 `sanitize`가 `generic_attributes`에 `class`, `id`, `data-math-style`을 넣어 모든 태그에 임의의 `class`·`id`를 허용해 [SPEC.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/SPEC.md) §2.6.4 기준보다 넓었습니다.
- **수정 내용**:
  - `class`, `id`, `data-math-style`을 `generic_attributes`에서 빼고 필요한 태그(`div`, `p`, `code`, `sup`, `section`, `a`, `li`, `h1`~`h6`, `span`)에만 허용했습니다.
  - `attribute_filter`로 comrak 출력에 필요한 클래스(`markdown-alert`, `markdown-alert-*`, `markdown-alert-title`, `language-*`, `anchor`, `footnote-ref`, `footnote-backref`, `footnotes`), id 접두사(`h-`, `fn-`, `fnref-`), `data-math-style`(`inline`/`display`)만 통과시키고 비허용 토큰은 제거(빈 `class` 속성은 삭제)했습니다.
  - 기존 골든 테스트 5건과 `devtools/preview/sample-docs.json` 출력이 변경 없이 유지됨을 확인했습니다.
- **추가한 테스트** (수정 전 실패 재현 후 통과):
  - `render::tests::sanitize_restricts_classes_and_ids_to_allowed_prefixes`
- **커밋**: `28f33dd`

### 5) `tauri.conf.json`: CSP `https://mdlocal.localhost` 제거 (`76682ba`)
- **원인**: [SPEC.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/SPEC.md) §2.4에서 `useHttpsScheme=false`로 고정해 `https://mdlocal.localhost`를 사용하지 않는데 [tauri.conf.json](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/tauri.conf.json)의 `img-src`에 남아 있었습니다.
- **수정 내용**: `img-src`를 `'self' data: blob: mdlocal: http://mdlocal.localhost`로 정리했습니다.
- **추가한 테스트** (수정 전 실패 재현 후 통과):
  - `state::tests::csp_allows_non_https_mdlocal_only` ([state.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/src-tauri/src/state.rs))
- **커밋**: `76682ba`

### 6) `devtools/preview/mock-tauri.js`: 모의 IPC 응답 필드 보완 (`86ff466`)
- **원인**: [mock-tauri.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/devtools/preview/mock-tauri.js)의 `render_preview`에 `frontmatter`가 빠져 편집 미리보기에서 frontmatter가 사라졌고, `save_doc`에 `version`과 `textInfo`가 없어 `ui/editing.js`의 `applySaved` 버전 갱신 분기가 실행되지 않았습니다.
- **수정 내용**: `render_preview` 응답에 `frontmatter`를 추가하고, 문서별 `docVersion`을 관리해 `save_doc`이 증가하는 `version`과 `textInfo` 사본을 반환하도록 수정했습니다(문서 전환 시 `docVersion` 초기화).
- **추가 검증** (macOS 내장 `jsc`로 수정 전 실패 재현 후 통과): `render_preview`의 `frontmatter` 반환, `save_doc`의 `version` 증가·`textInfo` 반환·문서 전환 시 `version` 초기화 확인.
- **커밋**: `86ff466`

### 문서 갱신 (`72627a2`)
- [HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/docs/HANDOFF.md) §6 표의 6개 항목을 모두 **해결**로 갱신했습니다.

---

## 2. 전체 검증 결과

| 검증 항목 | 실행 명령 | 통과 수 | 결과 / 비고 |
|---|---|---|---|
| Rust 단위·골든 테스트 | `. "$HOME/.cargo/env" && cd src-tauri && cargo test` | **37/37** | 실패 0, 무시 0 (`0.05s`, 신규 단위 테스트 7개 + 기존 30개) |
| macOS 디버그 `.app` 빌드 | `cd src-tauri && cargo tauri build --debug --bundles app` | **성공** | `md-viewer.app` 생성 (`54.03 MiB`, `12.52s`) |
| P1b 수용 시험 | `python3 -I scripts/p1b_acceptance.py` | **11/11** | 앵커 유지·삭제·원자적 교체·연속 쓰기 작성 중 표시/해제·수렴(`0.99s`)·인코딩·frontmatter 전 항목 통과 |
| P2 수용 시험 | `python3 -I scripts/p2_acceptance.py` | **12/12** | 왕복 저장 4종·CP949 표현 불가·저장 중 입력·문서 전환·검사 3/5 충돌·읽기 전용 복구·연속 이미지·충돌 후 형식 유지 전 항목 통과 |
| 미리보기 모의 IPC 검증 | macOS `jsc`로 `devtools/preview/mock-tauri.js` 실행 | **통과** | `render_preview` `frontmatter` 및 `save_doc` `version`·`textInfo` 확인 |
| 예시 렌더러 회귀 확인 | `cargo run -q --example render_md ... \| diff -u ../devtools/preview/sample-docs.json -` | **통과** | 출력 차이 0줄 |

---

## 3. 남은 문제 / 결정 필요

- **Windows 실기 확인 필요** ([HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/docs/HANDOFF.md) §6 마지막 항목): `watcher.rs`·`tree.rs`의 `canonicalize()`(`\\?\` verbatim 경로)와 `notify` 이벤트 경로 비교 일치 여부 및 `p2_acceptance.py`의 Windows 전용 `⑥ 공유 위반 복구`는 macOS 환경에서 검증할 수 없어 미확인 상태로 남겼습니다.
- **결정 필요 없음**: 6개 수정 항목 모두 스펙과 충돌 없이 반영했으며, 임시 파일명 변경(항목 3)은 [SPEC.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-work/SPEC.md) §6.1.1·§6.1.2·§12에 먼저 반영했습니다.
