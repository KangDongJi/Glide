# 추가 작업 구체화 계획 (v3.2 초안)

- 작성: 2026-12-02
- 범위: `docs/HANDOFF.md` §7 항목을 실행 가능한 작업 단위로 쪼갠 것
- 기준: `SPEC.md` v3.2 초안(§4.8, §5.6, §5.7, §8.3, §8.4), `AGENTS.md`
- 상태: **검토 전**. 이 문서와 스펙 초안은 외부 검증 후 확정한다.

규모 표기: **S** 1일 이하 · **M** 2~4일 · **L** 1주 이상 (한 사람 기준 추정, 실측 아님)

---

## 0. 공통 규칙

모든 항목에 적용한다.

1. **스펙 먼저**: §2 이후 "스펙 미반영" 항목은 구현 전에 `SPEC.md` 해당 절과 §12 변경 이력을 먼저 고친다.
2. **새 명령 등록 4곳**: `src-tauri/build.rs`의 `AppManifest`, `src-tauri/src/main.rs`의 `generate_handler!`, `src-tauri/capabilities/main.json`, `devtools/preview/mock-tauri.js`.
3. **문서 유래 값**은 `textContent`로만 DOM에 넣는다. `innerHTML`은 ammonia를 거친 렌더링 결과에만.
4. **검증 명령**(완료 주장 전에 실제 실행):
   ```bash
   cd src-tauri && cargo test
   cd src-tauri && cargo tauri build --debug --bundles app
   python3 -I scripts/p1b_acceptance.py
   python3 -I scripts/p2_acceptance.py
   ```
   GUI 수용 시험은 샌드박스가 아닌 사용자 GUI 세션에서 실행한다(HANDOFF §3.1 교훈).
5. 렌더링 출력이 바뀌면 `UPDATE_GOLDEN=1 cargo test golden` 후 `src-tauri/tests/render/*.html` 변경을 직접 검토한다.

---

## 1. 사전 정리: 현재 코드에서 확인한 사실

| 사실 | 근거 | 영향 |
|---|---|---|
| rename(임시 파일 → `os.replace`) 방식 외부 저장은 **이미 P1b ③에서 시험 중**이며 통과 | `scripts/p1b_acceptance.py:111-117`, `watcher.rs`는 이벤트 종류와 무관하게 **경로가 열린 문서와 같으면** `recheck_doc` | HANDOFF §7.2의 "rename 시험(높음)"은 **새 시험이 아니라 범위 확인**으로 낮춘다. 남은 것: ① 삭제 후 새로 만들기(unlink → create) 방식 ② Windows 실기 ③ 대상 경로가 심볼릭 링크인 경우 |
| 감시자가 **열린 문서를 하나로 가정** | `watcher.rs` `current_doc()`이 `docs.iter().next()` | 탭(P4) 구현 시 필수 변경 지점 |
| 새 문서를 열면 기존 세션을 모두 지움 | `state.rs`의 `docs.clear()` (94, 111행) | 탭(P4) 구현 시 필수 변경 지점 |
| JS 상태가 문서 하나 | `ui/app.js` `state.doc`, 이벤트마다 `ch.docId !== state.doc.docId`이면 버림 | 탭(P4)에서 탭 맵으로 바꿈 |
| 충돌 Diff는 Rust `similar` 통합 Diff 문자열 | `edit.rs:290-294` | 타임라인 Diff(§5.6)가 같은 함수를 재사용 |
| 체크박스는 ammonia가 `type`·`checked`·`disabled`만 허용 | `render.rs:73` | 토글(§5.7)은 HTML 계약을 바꾸지 않고 JS 가로채기로 구현 |
| comrak 1.2.0에 `extension.highlight`(`==텍스트==` → `<mark>`) 있음 | `comrak-1.2.0/src/parser/options.rs:692` | `==하이라이트==`는 옵션 1줄 + 골든 테스트로 끝남(S) |

---

## 2. 작업 순서 (권장)

의존 관계와 위험을 기준으로 정했다.

```
[0] rename 범위 보강 시험 (S)
[1] ==하이라이트== (S)                         ← 독립, 빠른 성과
[2] P3a 완료 (Mermaid·Diff 하이라이트·섹션 복사) ← 기존 계획. 아래 다수의 선행
 ├─ [3] 서식 있는 복사 (S~M)                    ← §5.4 섹션 복사에 붙임
 ├─ [4] 외부 변경 타임라인 §5.6 (M)            ← §5.5 Diff 하이라이트 이후
 ├─ [5] 체크박스 토글 §5.7 (M)
 ├─ [6] 외부 편집기 열기 §8.3 (S~M)
 └─ [7] 작성 완료 알림 (S)
[8] P3b ERD (기존 계획) → [9] 플로차트 도구 §4.8 (M~L)
[10] P4 문서 탭 §8.4 (L)                        ← 상태 모델 변경, 가장 위험
[11] 그 외 후보 (테마 분리, 집중 모드, 슬라이드쇼, docx, 명령 팔레트, 배포, README)
```

---

## 3. 항목별 상세

### [0] rename 방식 외부 저장 — 범위 보강 (S)
- **목표**: 에이전트·편집기의 다양한 저장 방식에서 열린 문서가 갱신되는지 확인.
- **작업**
  1. `scripts/p1b_acceptance.py`에 사례 추가: ④-b 삭제 후 새로 만들기(`unlink` → 100ms 대기 → 새 파일 쓰기), ④-c 다른 디렉터리의 임시 파일을 `rename`으로 옮겨오기.
  2. 실패하면 `watcher.rs`에서 `Remove` 직후 같은 경로의 `Create`를 `Missing`으로 확정하기 전에 §6.2 재시도(100ms×3) 안에서 흡수하는지 확인·수정.
- **완료 기준**: 두 사례 모두 앵커 블록 유지, 1초 안에 최종본 수렴, `doc://missing` 미발생.
- **스펙**: 변경 없음(P1b 기준 ①의 범위 안). 결과만 HANDOFF에 기록.

### [1] `==하이라이트==` (S)
- **스펙 먼저**: §4.1 comrak 설정 표에 `extension.highlight = true` 행 추가, §12 기록.
- **작업**: `render.rs` 옵션 1줄. ammonia 허용 태그에 `mark`가 포함되는지 확인(기본 목록 포함 예상 — 골든 테스트로 확정). `app.css`에 라이트·다크·인쇄 `mark` 색.
- **시험**: `tests/render/`에 `highlight.md` 골든 추가(코드 스팬 안 `==`는 변환 안 됨, 중첩 강조, 줄바꿈 경계).
- **완료 기준**: 골든 통과, 다크 테마 대비 4.5:1 이상.

### [3] 서식 있는 복사 (S~M)
- **스펙 먼저**: §5.4에 "서식 복사" 추가 — 섹션 메뉴와 본문 선택 영역에서 `text/html` + `text/plain` 동시 기록.
- **작업**
  1. 복사 HTML은 현재 DOM의 렌더링 결과(이미 ammonia 통과)를 복제하고, `mdlocal://` 이미지는 **제외하거나 대체 텍스트로 바꾼다**(로컬 경로·grant 토큰 유출 방지).
  2. Mermaid SVG는 PNG 데이터 URL로 바꿀지 결정 필요 → 1차는 "[다이어그램]" 자리표시.
  3. `id`·`data-sourcepos`·앱 전용 클래스 제거.
- **시험**: 브라우저 미리보기(`devtools/preview`)에서 클립보드 HTML에 `mdlocal`, `data-sourcepos`, grant 토큰이 없는지 자체 보고서로 확인.
- **위험**: WKWebView에서 `ClipboardItem` 다중 형식 지원 여부 → 착수 시 확인(SPEC §13 추가).

### [4] 외부 변경 타임라인 §5.6 (M)
- **Rust**
  1. `state.rs` `DocSession`에 `timeline: VecDeque<TimelineEntry>`, `timeline_bytes: usize`.
  2. `watcher.rs` `recheck_doc`에서 외부 변경 확정 시 기록. `doc://writing active=true`인 동안은 마지막 `external` 항목 덮어쓰기.
  3. `save.rs` 저장 성공 시 `self` 항목 기록.
  4. 한도(50개/20MB, `open` 항목 보존) 적용 함수 + 단위 테스트.
  5. 명령 `timeline_list`, `timeline_diff`(`edit.rs` Diff 함수 재사용), `timeline_text`. 이벤트 `doc://timeline`.
- **UI**: 우측 패널 탭 "변경 기록"(목록·Diff 보기·되돌리기). Diff는 `<pre>`에 `textContent`.
- **시험**: Rust 단위(한도·작성 묶음·`open` 보존), P3c 기준 ①~④를 `scripts/p3c_acceptance.py`(신규)로.
- **열린 질문**: 작성 묶음 판정이 §5.2의 `active` 신호(3초 안 2회 초과)에 의존 → 느린 에이전트(5초 간격 쓰기)는 매번 별도 항목이 됨. 허용할지, 묶음 창을 따로 둘지 검증 의견 필요.

### [5] 읽기 모드 체크박스 토글 §5.7 (M)
- **Rust**: `edit.rs`에 `toggle_task` — 세션 원문에서 줄 찾기(절대 줄 번호, frontmatter 포함) → 정규식 확인 → 1글자 교체 → `save.rs` 저장 절차 호출 → 재렌더링. 오류 `TaskMismatch` 추가.
- **UI**: `viewer.js`에서 `li.task-list-item`(comrak 출력 클래스 — 골든으로 확인) 클릭 가로채기. 허용 조건 미충족 시 비활성 표시.
- **시험**: Rust 단위(정규식: `-`/`*`/`+`/`1.`/`1)`/인용 안/들여쓰기/`X` 대문자, 코드 블록 안 `- [ ]`는 `li`가 아니므로 대상 아님), 바이트 비교(UTF-8·BOM·CRLF·CP949), 3·5단계 외부 쓰기 충돌.
- **위험**: `disabled` 입력은 클릭 이벤트를 발생시키지 않음 → 부모 `li`나 오버레이에서 받아야 함(SPEC §13 #14).

### [6] 외부 편집기로 해당 줄 열기 §8.3 (S~M)
- **Rust**: `commands.rs`에 `open_in_editor` — `editor` 값은 enum으로 역직렬화(목록 밖 값은 serde 단계에서 거부), 경로는 세션에서, 퍼센트 인코딩, `tauri-plugin-opener`의 Rust API로 호출.
- **설정 저장**: 편집기 선택은 §8.2 세션 저장소(P4 전에는 임시로 앱 데이터 `settings.json`).
- **시험**: URL 생성 단위 테스트(한글·공백·`#`·`?`·`%` 포함 경로, Windows 드라이브 문자), 실기로 VS Code·Cursor 열기(§13 #13).
- **위험**: `vscode://file/…`는 VS Code가 확인 대화상자를 띄우는 경우가 있음(편집기 쪽 정책) → 문서화만.

### [7] 작성 완료 알림 (S)
- **스펙 먼저**: §5.2에 "작성 중 → 종료 전환 시, 창이 포커스를 잃은 상태면 OS 알림(설정, 기본 꺼짐)" 추가.
- **작업**: `tauri-plugin-notification` 추가 여부 결정 필요(새 플러그인 = 권한 표면 증가). 대안은 Dock 배지·창 제목 표시만 — **1차는 플러그인 없이 제목·Dock 배지**를 권장.

### [9] 플로차트 도구 §4.8 (M~L)
- **선행**: P3a Mermaid 내장, P3b `diagram.js` 버전 어댑터.
- **작업**
  1. 어댑터: Mermaid 파싱 결과에서 노드·간선·서브그래프 추출(공개 API 확인 — §13 #15), SVG 요소 대응.
  2. 그래프 계산(JS, 순수 함수): 상류/하류 BFS, 두 노드 경로, 시작·끝·고립 노드, 순환(Tarjan SCC), 레이블 없는 분기.
  3. 상세 패널·검색·방향 전환(사본 재렌더, 캐시 키에 방향).
- **시험**: 그래프 계산은 브라우저 없이 시험 가능한 순수 함수로 분리하고 기대값 표 시험. 노드 200개 성능.
- **열린 질문**: `subgraph` 자체에 간선이 연결된 경우(`A --> SG1`) 상류·하류 계산에서 서브그래프를 노드로 볼지, 내부 노드 전체로 펼칠지.

### [10] 문서 탭 §8.4 (L) — 가장 위험
- **단계 분할**(각 단계마다 P1b·P2 회귀 통과 필수)
  1. **Rust 다중 세션화**: `docs.clear()` 제거, `current_doc()`을 "열린 모든 문서"로, `close_doc` 추가. UI는 아직 단일 문서(탭 UI 없음)로 두고 회귀 확인.
  2. **JS 상태를 탭 맵으로**: `state.doc` → `state.tabs: Map<docId, Tab>` + `activeId`. 이벤트 라우팅 규칙 변경(§2.5 "탭 도입 후").
  3. **탭 UI·단축키**, 배경 탭 표시.
  4. **편집기 상태 교체**(CM6 `EditorState` 보관).
  5. **세션 복원·닫은 탭 다시 열기**.
- **시험**: P4 기준 ⑥~⑫를 `scripts/p4_tabs_acceptance.py`로. P2 ④를 탭 버전으로 다시 작성.
- **열린 질문**
  - 루트 전환 시 "모든 탭 닫기"가 사용자에게 너무 공격적인가? (대안: 루트 밖 문서는 "외부 문서" 탭 1개만 별도 grant로 허용)
  - 탭 20개 × 문서별 감시 재검사 비용(루트 감시 하나라 이벤트 수는 같지만 재읽기 대상 증가).

### [11] 그 외 후보 (각 S~M, 스펙 먼저)
| 항목 | 핵심 결정 사항 |
|---|---|
| 테마 CSS 파일 분리 | 1차는 **내장 테마만 파일로 분리**. 사용자 CSS 로드는 CSP(`style-src 'self'`)·`url()` 외부 요청·`@import` 차단 정책을 먼저 스펙에 |
| 본문 폭·글꼴·집중 모드 | 설정 저장 위치(§8.2 세션), 인쇄에는 영향 없음 |
| 슬라이드쇼 | `---`(thematic break) 기준 분할, frontmatter 제외, Mermaid 재렌더 크기 |
| Word 내보내기 | Rust 크레이트(`docx-rs` 등) 추가 = 의존성·라이선스 검토. 우선순위 낮음 |
| 명령 팔레트 | P4 빠른 열기와 같은 UI, 명령 목록은 정적 |
| Homebrew cask·universal 빌드 | 서명·공증(§9.4) 이후 |
| README 소개 | 코드 영향 없음. 아무 때나 |

---

## 4. 검증 요청 사항 (외부 검토자용)

1. 위 순서와 의존 관계가 타당한가? 빠진 선행 조건은?
2. 각 기능 초안(SPEC §4.8, §5.6, §5.7, §8.3, §8.4)이 기존 보안 경계(§2.4, §2.6)와 저장 안전성(§6.1)을 깨는 지점이 있는가?
3. §3의 "열린 질문" 5개에 대한 의견.
4. 완료 기준(SPEC §10 P3c·P3d·P4 ⑥~⑫)이 측정 가능하고 충분한가?
5. §1 "현재 코드에서 확인한 사실"이 실제 코드와 맞는가?
