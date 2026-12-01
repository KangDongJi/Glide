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
| P2 편집 | 미착수 | 다음 작업 |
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
| `fileio.rs` | BOM → 엄격 UTF-8 → CP949(추정) → 읽기 전용, 개행 감지, `read_stable` | §6.3, §6.2 |
| `tree.rs` | `ignore` 기반 스캔, 제외 목록, 제목·status | §3.2 |
| `watcher.rs` | 루트 재귀 감시(250ms), 재읽기·재시도·마지막 정상본 유지, 작성 중 감지, 트리 재스캔 | §5.2, §6.2 |
| `anchor.rs` | `similar` 줄 대응표 + `map_line` | §5.3 |

UI(`ui/`): `app.js`(상태·이벤트·SelfTest), `viewer.js`(앵커 캡처/복원, frontmatter 표), `tree.js`(트리·필터·너비 조절), `app.css`(테마·인쇄 여백 20/18mm).

## 3. 다음 작업 (우선순위 순)

### 3.1 P2 편집 (SPEC §3.3 편집 모드, §6.1, §6.3 저장, §6.4 붙여넣기, §10 P2)
1. **CodeMirror 6 내장**: npm 없이 단일 ESM 번들을 `ui/vendor/`에 넣는다(SPEC §1.2, §13 #4). 미니맵 확장 번들이 안 되면 편집기 미니맵만 P4로 미루고 스펙에 기록.
2. **분할 편집 모드** (`Cmd/Ctrl+E`): 좌 편집기, 우 미리보기(`render_preview{docId, rev, text}`, 120ms 디바운스, 문서별 최신 요청 1개), 스크롤 동기화(`data-sourcepos`).
3. **저장 절차** `save_doc{docId, rev, text, baseHash}` — SPEC §6.1.1 그대로:
   - 문서별 직렬 큐
   - 원래 인코딩·BOM·개행으로 재인코딩. CP949에서 표현 불가 문자가 있으면 `EncodingUnrepresentable`로 중단
   - `baseHash` 확인 → 같은 디렉터리 고유 임시 파일 + `sync_all` → 교체 직전 재확인 → `rename`(macOS) / `ReplaceFileW`+백업(Windows)
   - 성공 해시를 다음 `baseHash`로 연결, 밀려난 요청엔 `Superseded`
   - **무편집 저장은 쓰기 생략**(원본 바이트 동일). UTF-16은 읽기 전용 유지
4. **자기 저장 식별**: `saveGen` + 저장 직후 2초 창에서 같은 해시만 무시(`watcher.rs::recheck_doc`에 추가).
5. **충돌·미저장 처리**: `Dirty`/`Saving` 상태에서 외부 변경이 오면 `doc://conflict` → 외부 반영 / 내 변경 유지 / Diff 보기. 문서 전환·창 닫기(`CloseRequested`) 시 저장 / 저장 안 함 / 취소.
6. **이미지 붙여넣기** `paste_image{docId, rev, insertAt}`: `arboard` RGBA → `png` 인코딩, 8192px·50MB 한도, `./assets/<문서>-<시각>-<순번>.png` `create_new`.
7. **문서 검색** `Cmd/Ctrl+F`.
8. **P2 수용 시험** `scripts/p2_acceptance.py`: SPEC §10 P2 ①~⑦을 자체 보고서 방식으로 자동화. 특히 ① 무편집 왕복 바이트 동일, ② CP949 표현 불가 문자 저장 중단, ③④ 늦은 `Saved` 응답·문서 전환, ⑤ 저장 중 외부 쓰기 충돌(3·5단계 시점).

### 3.2 그 밖의 남은 항목
- **Windows 실기 검증**(P1a·P1b): 개발 NSIS 설치기, `.md`/`.markdown` 콜드·웜 열기, single-instance 정확히 한 번 전달, `http://mdlocal.localhost` 이미지. macOS에서는 할 수 없다.
- P1b 연속 쓰기 시험은 20초로 돌렸다. 스펙 문구는 2분이다: `python3 -I scripts/p1b_acceptance.py --burst-seconds 120`.
- `SPEC.md` §13의 남은 확인 항목(#2 yaml-rust2 RustSec 재확인, #3 Mermaid 패치 버전, #4 CM6 번들, #5 CSP, #8~#12).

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
