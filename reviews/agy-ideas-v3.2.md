# Antigravity 제안 — 추가·개선할 내용 (ColaMD 참고)

- 자문: Antigravity CLI `agy`, 모델 `gemini-4-neon-high`, `--mode plan --sandbox`(읽기 전용, 저장소 사본)
- 일시: 2026-12-02, 기준 커밋 `05c2861`
- 참고 자료: ColaMD 요약(요청자 제공, 사본에 `COLAMD-REFERENCE.md`로 넣음. 저장소에는 없음)
- 본문의 `file://` 링크는 임시 사본 경로이므로 저장소 상대 경로로 읽는다. 앞부분 진행 문구(1~9행)는 제외했다.

---

## 1. 요약

1. **에이전트 리뷰 루프 완성(새 기능)**: 원본 파일을 건드리지 않고 블록(`data-sourcepos`)에 리뷰 메모를 모아 `상대경로:L시작-L끝` 형식의 에이전트 지시 프롬프트로 한 번에 복사하는 기능은, ColaMD에 없는 `md-viewer`만의 핵심 차별점이 됩니다.
2. **실제 에이전트 문서 경로·안전망 구멍 메우기(개선)**: 현재 `tree::is_excluded`가 모든 숨김 폴더를 감시에서 먼저 차단해 `.claude/`·`.github/`·`.cursor/` 문서의 실시간 갱신이 꺼지는 결함과, 복구 사본의 전체 경로 노출·미완성 복구 UX, 그리고 원격 이미지 Rust 프록시의 SSRF 방어 누락을 스펙 단계에서 바로잡아야 합니다.
3. **MVP 범위 경량화 및 순서 재배치(범위 조정)**: MVP를 배포 완료 지점인 **P4(v1.0)**로 자르고 P5(백링크·깨진 링크·HTML 내보내기)와 P3b의 SQL DDL→ERD 자동 변환을 이후로 미루는 대신, 비용이 작고 정체성에 직결되는 **외부 편집기 열기(§14.3)**와 **읽기 고정(Freeze)**을 앞당기는 편이 제품 완성도와 출시 속도 모두 유리합니다.

---

## 2. 새 기능 제안 표

> 기존 [SPEC.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/SPEC.md) §1~§14와 [plan-v3.2-additions.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/docs/plan-v3.2-additions.md)에 없는 항목만 추렸습니다(총 7건).

| 우선 | 제안 | 왜 md-viewer에 맞는가(사용 장면) | ColaMD 참고 여부 | 들어갈 단계 | 보안·데이터 안전 영향 | 대략 규모 |
|---|---|---|---|---|---|---|
| 높음 | **비파괴 리뷰 메모 & 에이전트 프롬프트 일괄 복사** | AI가 생성한 긴 설계서·계획서를 검토할 때 문서를 직접 고치지 않고 여러 블록에 코멘트를 달아 둔 뒤, 버튼 한 번으로 `` `상대경로:L12-L18` `` + 원문 발췌 + 수정 지시 목록을 Markdown으로 복사해 Claude Code·Codex에 붙여넣음. 외부 변경 시 §5.3 `lineMap`으로 메모 줄 위치도 추적. | 아니오 | P6a | 원본 `.md`를 절대 수정하지 않음(메모리·세션 저장, 바이트 무손실). 전체 경로 대신 루트 기준 `rel`만 복사. 코멘트는 `textContent` 전용. | M |
| 높음 | **비정상 종료·실수 폐기 대비 임시 백업** (개선 성격의 신규 안전망) | 현재 §6.1.2 복구 사본은 "저장 실패"와 "충돌 상태 창 닫기"에만 생성됨. 편집 중 앱/OS 비정상 종료나 미저장 확인에서 실수로 "저장 안 함"을 눌렀을 때도 편집본을 되살릴 수 있어야 "데이터 손실 없이 가볍게 고치는 앱" 약속이 완결됨. | 예 (v2.6.0 버리기 전 `~/.colamd/recovered` 백업 참고) | MVP P4 또는 P6a | 워크스페이스 원본 파일에 손대지 않고 앱 데이터 폴더(`0o600`)에만 UTF-8 임시 저장. 정상 저장 시 삭제하고 폐기 백업은 보관 기한(예: 14일) 후 자동 정리해 민감 문서 장기 잔류 방지. | S~M |
| 높음 | **외부 변경 일시 정지 (읽기 고정 / Freeze 토글)** | 에이전트가 문서를 빠르게 고치는 중 특정 문단·표·다이어그램을 정독하거나 텍스트를 선택·복사할 때, 스크롤 앵커가 있어도 읽던 블록 자체가 바뀌면 작업이 끊김. §5.2 꼬리 추적의 반대편 컨트롤로, DOM 교체를 잠시 멈추고 "외부 변경 N건 대기 중 — 반영/Diff" 배지만 표시. | 아니오 | MVP P3a | 읽기 전용 UI 상태 전환. 백엔드 감시·`diskHash` 추적과 충돌 감지는 그대로 유지하므로 편집·저장 시 덮어쓰기 위험 없음. | S |
| 높음 | **사이드바 "최근 변경순" 정렬 & 워크스페이스 에이전트 활동 배지** | 에이전트·서브에이전트가 저장소 여러 문서(`SPEC.md`, `HANDOFF.md`, `reviews/*.md`)를 동시에 수정할 때 알파벳 트리에서는 방금 바뀐 문서를 찾기 어려움. 루트 감시 이벤트로 트리에 최근 변경 배지·경과 시각을 붙이고 "이름순 / 최근 수정순" 정렬 토글 제공. | 부분 (ColaMD v1.7은 목록 갱신만; 활동 추적·정렬은 없음) | MVP P4 또는 P6a | 기존 루트 감시 범위 안에서 상대 경로(`rel`)와 `mtime` 메타데이터만 수집. 새 파일 쓰기·권한 표면 없음. | S~M |
| 중간 | **CLI 표준 입력(`stdin`) 읽기 전용 보기 (`md-viewer -`)** | `git show HEAD~1:SPEC.md \| md-viewer -`, `gh pr view \| md-viewer -`, 에이전트 CLI 출력 파이프 등 임시 파일을 저장소에 만들지 않고 렌더링·다이어그램·인쇄만 빠르게 볼 때 유용. 필요 시 `다른 이름으로 저장`만 허용. | 아니오 | MVP P4 또는 P6 | 루트·`grant` 미발급(`mdlocal` 차단). 기존 `ReadOnly` 세션·32MB 상한·`comrak`+`ammonia` 파이프라인을 그대로 재사용해 추가 공격면 없음. | S |
| 중간 | **체크리스트 진행률 요약 & 미완료 항목 점프** | AI 에이전트가 작성한 작업 계획서·인계 문서의 `- [x]`/`- [ ]` 진행률을 상태 바·목차 상단에 `14/20` 형태로 요약하고 다음 미완료 항목으로 바로 이동. P6a 읽기 모드 체크박스 토글(§14.2)과 결합 시 계획서 검토 효율이 높아짐. | 아니오 | P6a | 렌더링 결과의 읽기 전용 집계. 파일 쓰기·경로 처리 없음. | S |
| 낮음 | **스마트 줄바꿈(`hardbreaks`) 보기 전용 토글** | 한국어 기술 메모나 일부 LLM 출력은 단일 개행을 줄바꿈으로 의도하는 경우가 많음(추정). 기본값은 CommonMark 준수(OFF)로 두고, 필요할 때만 보기 전용으로 `comrak` `render.hardbreaks`를 켜서 가독성 확보. | 예 (스마트 줄바꿈 참고, 단 기본 OFF로 규격 우선) | P6 (§14.10) | 렌더링 옵션 전환만 수행. 원본 파일 바이트와 저장 결과에 영향 없음. | S |

---

## 3. 기존 스펙·계획 개선 제안 표

> 현재 [SPEC.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/SPEC.md)와 구현 코드에서 확인한 결함·계약 공백·보안 경계 보강 항목입니다(총 7건).

| 우선 | 위치 (SPEC § 또는 파일:줄) | 현재 | 개선안 | 근거 |
|---|---|---|---|---|
| 높음 | SPEC §3.2, §6.2 / [watcher.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/watcher.rs#L202-L208), [tree.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/tree.rs#L45-L54), [tree.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/tree.rs#L71) | `tree::is_excluded`가 `.`으로 시작하는 모든 폴더를 제외하고 `watcher.rs:203`이 열린 문서 비교보다 먼저 실행해, `.claude/plans/*.md`·`.github/*.md`·`.cursor/*.md`를 직접 열어도 **실시간 감시가 동작하지 않음**. 트리에서도 무조건 숨김. | ① `watcher.rs`에서 열린 문서 경로 일치 검사를 `is_excluded`보다 먼저 수행(`.git/` 내부만 제외). ② §3.2에 숨김 폴더 정책 명시(기본 숨김 + "숨김 폴더 표시" 토글 또는 `.claude`/`.github`/`.cursor` 등 허용 목록, `.git`은 항상 제외). | AI 에이전트 계획서·스킬·규칙 문서는 숨김 폴더에 놓이는 경우가 매우 많음. 현재 코드는 §6.2 "열린 문서 감시" 계약과 어긋남. |
| 높음 | SPEC §2.5, §6.1.2 / [edit.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/edit.rs#L75-L86), [save.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/save.rs#L156-L159), [commands.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/commands.rs#L122), [app.js](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/ui/app.js#L399) | §2.5와 작업 규칙 §0 #4는 UI에 전체 경로와 OS 오류 원문을 주지 않는다고 정했으나, `recoveries`·`recover_error`·`ReplacePartial`·`e.to_string()`이 전체 경로를 반환 중. 또 `app.js:399`는 복구 목록을 알림창으로만 띄우고 열기·Diff·폐기 수단이 없어 실행할 때마다 반복 노출됨. | 복구 사본에 불투명 ID(또는 `recovery/` 이하 상대명)를 부여하고 `open_recovery`·`discard_recovery` 명령과 자동 만료 정리를 §6.1.2에 추가. 모든 `CmdError`에서 OS 원문 경로를 제거해 내부 로그에만 기록. | 경로 비노출 신뢰 경계 일관성 확보 및 데이터 복구 기능의 실제 사용성 완결. |
| 높음 | SPEC §5.5, §10 P5, §14.1 | §5.5·§14.1은 앱을 **연 뒤**의 변경만 추적해, 에이전트 작업이 끝난 후 문서를 열면 변경점이 보이지 않음. §10 P5 "Git 변경 표시"는 한 줄만 있고 구현 방식·보안·UI 계약이 전무함. | §5.5 변경 하이라이트에 비교 기준 전환("직전 외부 변경" / "Git HEAD")을 통합해 앱 실행 전 에이전트 수정분도 같은 하이라이트·`F7` 이동으로 리뷰하게 명세. Git 조회는 명령 주입을 피하는 방식(순수 Rust `gix` 또는 경로 검증+고정 인자 `git`)을 §1.1·§2.6에 사전 결정. | "에이전트 작업 완료 후 앱으로 결과 검토"는 핵심 사용 흐름(추정). P5 스펙 공백을 §5.5와 일관되게 채움. |
| 높음 | SPEC §2.4, §2.6.2, §13 #8 | §13 #8이 원격 이미지 허용 시 CSP 동적 변경 대신 Rust 프록시로 받아 `mdlocal`로 제공하는 방식을 검토 중이나, 네트워크 보안 규칙이 명세돼 있지 않음. | Rust 프록시를 채택할 경우 §2.4/§2.6에 **SSRF 방어 규칙**(루프백·사설·링크로컬·클라우드 메타데이터 IP 차단, 리다이렉트마다 IP 재검증, 리다이렉트≤3, 타임아웃, 응답 크기 상한 예: 20MB, 이미지 매직 바이트 검증, 쿠키·인증 헤더 미전송)을 필수 요건으로 명시. | 위협 모델이 "악성 문서"(§2.6.3)이므로 방어 없는 Rust HTTP 프록시는 로컬 서비스·내부망 탐색 경로가 됨. |
| 중간 | SPEC §5.4, §6.4 / [app.js](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/ui/app.js#L245-L246) | `app.js:245`가 `href.split('#')`으로 프래그먼트를 버려 `[설계](other.md#h-sec)` 클릭 시 해당 헤딩으로 이동하지 못함(§5.4가 복사해 주는 앵커 링크를 앱 스스로 못 따라감). 또 §5.4는 `#h-slug`만 복사해 줄 번호 기반 CLI 에이전트 지시에 바로 쓰기 번거로움. | ① `openLink`가 `#fragment`를 유지해 새 문서 렌더링 직후 해당 `id`로 스크롤하도록 §6.4에 명시. ② §5.4 섹션(및 블록) 복사 메뉴에 `상대경로:L시작-L끝` 형식 추가. | 자가 생성 링크의 왕복 동작 보장 및 에이전트 프롬프트 인용 효율 개선. |
| 중간 | SPEC §6.2 / [watcher.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/watcher.rs#L277) | `watcher.rs:277`은 바이트 해시가 같아도(`h == old_hash`) 직전 저장 후 2초가 지났으면 `Ignored`를 반환하지 않고 `Changed`로 처리함. macOS Spotlight·백신·`touch` 같은 무변경 메타데이터 이벤트에도 불필요한 재렌더링과 `WritingTracker` 증가가 발생할 수 있음. | 해시 불변(`h == old_hash`)은 `Missing` 해제 사례(④-d)를 제외하고 무시하도록 §6.2와 조건식을 정리(외부에서 같은 내용으로 되돌린 경우는 중간 상태 해시가 달랐을 때만 감지 가능함을 명시). | 코드(`watcher.rs:277`)에서 확인된 오탐 경로 제거. 불필요한 DOM 교체·`작성 중` 오표시 방지. |
| 중간 | SPEC §2.5, §2.6.4, §4.5, §6.3, §8.2 / [render.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/render.rs#L91-L126), [open_queue.rs](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/src-tauri/src/open_queue.rs#L41-L53) | ① §4.5는 코드 펜스 `title="..."`을 AST에서 읽는다 했으나 `render.rs`와 §2.6.4 `ammonia` 허용 목록에 제목 전달 속성이 없음. ② §6.3은 "인코딩을 바꿔 다시 열 수 있음"이라 했으나 §2.5 IPC 표에 명령이 누락됨. ③ §8.2의 `--root <dir>` CLI 인수가 `open_queue.rs:43`에서 무시되어 다음 토큰 `<dir>`이 일반 열기 대상으로 오인됨. | P3a·P4 착수 전에 ① 코드 제목 전달 속성(`data-code-title` 등)을 §2.6.4·골든 테스트에 추가, ② `reopen_with_encoding{docId, encoding}`을 §2.5에 명시, ③ `open_queue::push_args`의 `--root <dir>` 파싱 계약을 구체화. | 구현 착수 전 스펙-코드 계약 불일치 해소(보안 허용 목록·CLI 오동작 예방). |

---

## 4. ColaMD에서 배우지 말아야 할 것

1. **WYSIWYG 편집 ([COLAMD-REFERENCE.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/COLAMD-REFERENCE.md#L11))**
   - §0 비목표와 일치합니다. WYSIWYG는 Markdown을 AST로 왕복 직렬화하면서 공백·표 정렬·주석·리스트 마커를 바꾸기 쉬워 Git diff와 에이전트 패치(`similar`/줄 번호)를 오염시킵니다. 지금의 "읽기 모드 + CM6 원문 분할 편집 + 무편집 원본 바이트 보존(§6.3)"이 기술 문서에 압도적으로 안전합니다.
2. **로컬 이미지 `file://` 직접 참조와 보안 경계 부재 ([COLAMD-REFERENCE.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/COLAMD-REFERENCE.md#L16))**
   - `file://` 직접 노출은 악성 문서가 워크스페이스 밖 파일이나 로컬 SVG/HTML을 참조할 여지를 줍니다. `md-viewer`의 `mdlocal://` + 루트 `grant` + 경로 정책 + `ammonia` + strict CSP 조합은 신뢰할 수 없는 에이전트/외부 저장소 문서를 여는 데 있어 핵심 강점이므로 유지해야 합니다.
3. **툴바·상태 표시줄·상시 사이드바를 없애는 극단적 미니멀 UI ([COLAMD-REFERENCE.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/COLAMD-REFERENCE.md#L15))**
   - 일반 글쓰기 앱에는 깔끔하지만, AI 생성 기술서 작업에서는 **인코딩(CP949 추정)·개행(CRLF/혼합)·읽기 전용·감시/작성 중·충돌 경고**가 눈에 바로 보여야 데이터 손실을 막을 수 있습니다. 현재의 절제된 툴바·상태 바·접이식 3단 레이아웃이 정체성에 맞습니다.
4. **검증 없는 사용자 CSS 파일 테마 로딩 ([COLAMD-REFERENCE.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/COLAMD-REFERENCE.md#L15))**
   - 임의 CSS 파일은 `url(https://...)` 기반 외부 요청(추적·데이터 유출), `@import`, UI 위장(충돌·읽기 전용 배너 숨김) 경로가 됩니다. §14.10에서 테마 확장을 하더라도 1차는 내장 테마로 한정하고, 사용자 커스터마이징이 필요하면 임의 CSS 대신 검증된 색상·글꼴 변수(JSON 토큰) 수준으로 제한하는 것이 안전합니다.
5. **다중 창(Multi-window) 및 Electron 기반 플랫폼(Linux·iOS) 동시 확장 ([COLAMD-REFERENCE.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/COLAMD-REFERENCE.md#L6-L12))**
   - 여러 창은 단일 루트 `grant`·감시자·`open_queue`·Windows `single-instance`·세션 복원 복잡도를 크게 키웁니다. 지금도 Windows 실기 검증이 남아 있으므로 macOS·Windows 단일 창 완성도에 집중하는 것이 맞습니다.
6. **일반 저작·발표 기능(Word 내보내기·슬라이드쇼)의 조기 확장 ([COLAMD-REFERENCE.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/COLAMD-REFERENCE.md#L13))**
   - 기술서 뷰어·에이전트 협업 도구의 초점을 흐리고 외부 크레이트 의존성·유지보수 표면만 늘립니다.

---

## 5. MVP 범위 조정 의견

### MVP에서 빼서 P6(v1.1+)로 미룰 항목
1. **P5 확장(백링크·깨진 링크 검사·단일 HTML 내보내기)을 MVP(v1.0) 밖으로 분리**
   - P4 완료 시점에 이미 설치기·서명·공증·단일 인스턴스·전체 검색·세션 복원까지 배포 가능한 제품이 됩니다. 백링크와 깨진 링크 검사는 위키/노트 관리 성격이 강하고 1,000문서 인덱스 유지·검증 부담이 큽니다(추정). **v1.0 MVP를 P1a~P4로 확정**하고, P5 항목은 P6a(타임라인·체크박스·리뷰 메모)와 우선순위를 다시 겨뤄 선택하는 편이 출시 속도와 품질 면에서 유리합니다.
   - 단, P5 중 **"Git 변경 표시"**만은 AI 에이전트 리뷰와 직결되므로 §5.5와 통합해 v1.1 최우선 후보로 유지하는 것을 권장합니다.
2. **P3b 중 "SQL DDL → ERD 자동 변환(`sqlparser`)"을 P6b(다이어그램 확장)로 이관 검토**
   - `erDiagram` 렌더링·연관 강조·상세 패널은 기술서에서 유용하지만, 3개 방언(PostgreSQL·MySQL·SQLite) DDL 의미 해석과 9개 완료 기준 검증(§10 P3b)은 공수 대비 실제 빈도가 좁을 수 있습니다(추정). AI 에이전트는 이미 `erDiagram` 블록을 직접 생성할 수 있으므로, MVP에는 `erDiagram` 도구만 두고 DDL 변환은 P6b 플로차트 도구와 함께 다루는 편이 균형 잡힙니다.
3. **P4 이관분 "편집기 미니맵(`@replit/codemirror-minimap`)" 보류**
   - §12에서 확인됐듯 npm 없는 단일 번들 구성과 충돌합니다. 뷰어 미니맵이 이미 있고 "가볍게 고치는" 편집기 정체성상 번들 우회 비용을 들일 우선순위가 낮으므로 MVP에서 빼고 P6 이후로 미루거나 제외하는 것을 권장합니다.

### MVP 안으로 앞당기거나 반드시 지킬 항목
1. **앞당기기 권장 — 외부 편집기로 해당 줄 열기(§14.3, S~M) → P4(또는 P3a)**
   - `md-viewer`가 의도적으로 "가벼운 편집기"를 택한 만큼, 본격 수정이 필요할 때 `Cmd/Ctrl+Shift+E`로 VS Code·Cursor의 정확한 줄로 넘기는 탈출구는 v1.0 체감 완성도를 크게 끌어올립니다(추정). P5보다 규모는 훨씬 작고 일상 빈도는 높습니다.
2. **앞당기기 권장 — 숨김 폴더 감시 수정(개선 #1, S) 및 읽기 고정/Freeze 토글(제안 #3, S) → A3 / P3a**
   - AI 에이전트가 `.claude/`·`.github/` 문서를 쓰거나 빠르게 문서를 갱신할 때 바로 부딪히는 문제이므로, P3a 렌더링 확장 단계에 함께 넣는 편이 가장 자연스럽습니다.
3. **현행 유지 권장 — 문서 탭(§14.5, P6c, L)은 MVP에 넣지 않음 & Windows 실기 검증(A1·A2) 선행 고수**
   - 탭은 `state.rs`·`watcher.rs`·`editing.js` 전반을 바꾸는 대형 작업(L)이므로 MVP 이후로 둔 현재 판단이 정확합니다. 반대로 Windows 실기 검증(A1·A2)을 P3a보다 먼저 두는 현재 [plan-v3.2-additions.md](file:///private/tmp/claude-501/-Users-kang--claude-spares-spare-rrhbWG/bf19a17e-8157-4d48-bbb8-de8f3b421845/scratchpad/agy2/mdv/docs/plan-v3.2-additions.md#L58-L59) 순서는 OS별 결함(`\\?\` 경로·`ReplaceFileW`·WebView2)이 누적되지 않도록 반드시 유지해야 합니다.
