60초 연속 쓰기 프로파일링(`rust`/`ipc`/`dom` 구간 분해)이 곧 끝납니다. 결과를 확인한 뒤 원인을 수정하고 2분 연속 쓰기(`--burst-seconds 120`)로 재검증하겠습니다.
디버그 `.app` 빌드와 `scripts/p3a_acceptance.py`(코드 블록·KaTeX·Mermaid 오류 격리/줌/SVG·PNG 내보내기/테마 캐시·표 복사·섹션 도구·우측 패널·CSP 위반 0건·Diff/작성 중 유예·1MB/30다이어그램 성능)를 실행 중입니다. 결과가 나오면 확인하겠습니다.
A4(`997c93a`) 커밋을 마쳤고, `cargo test` · 디버그 `.app` 빌드 · `scripts/p3a_acceptance.py` 재검증을 실행 중입니다. 완료되면 `p1b_acceptance.py`와 `p2_acceptance.py` 회귀 시험까지 연달아 돌리겠습니다.
`feat/p3a-rendering` 브랜치에서 **A3(P1b 시험 보강·2분 연속 쓰기·수렴 측정 개선)**, **A4(SPEC §13 #3·#5·#8 확인 및 반영)**, **A5(P3a 렌더링 확장 전체 1~5)** 작업을 완료하고 검증했습니다. (`SPEC.md` §14 및 §14.10 후보는 구현하지 않았습니다.)

---

## 1. 항목별 작업 보고

### A3. P1b 시험 보강 및 1초 수렴 측정 개선 (`76bb966`, `32e2910`)
- **목표 / 원인**:
  1. **삭제 후 재생성·타 디렉터리 rename·같은 바이트 재생성**: 기존 [watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/watcher.rs)는 재시도가 `0..3`(최초 1회 + 재시도 2회 = 200ms)뿐이어서 §6.2("100ms 간격 최대 3회 다시 읽기")보다 짧았고, `DocSession`이 `missing` 상태를 추적하지 않아 삭제 후 **같은 바이트로 재생성**할 때 해시 일치로 조기 반환되어 `Missing`이 풀리지 않는 결함이 있었습니다.
  2. **④ 1초 수렴 불안정 및 2분 연속 쓰기 지연 원인(측정 + 앱 양쪽 확인)**:
     - **측정 쪽**: [commands.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/commands.rs) `debug_report`가 비원자적 `std::fs::write`를 써 폴링 중 반쪽 JSON을 읽을 수 있었고, [p1b_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/scripts/p1b_acceptance.py)가 마지막 쓰기 뒤 `sleep(0.1)`까지 지나 `stop`을 찍으며 DOM 반영 시각 대신 보고서 폴링 시각을 재고 있었습니다.
     - **앱 쪽**: (a) `notify-debouncer-full` 콜백 스레드에서 `recheck_doc`를 동기 실행해 재시도·렌더링 동안 디바운서 루프가 막혔고, (b) 2분 연속 쓰기(`--burst-seconds 120`, 1,200회 append) 실측에서 `rust=2.2s` 지연(초기 13/14 실패, `app=2.31s`)이 드러났습니다 — macOS FSEvents가 장시간 동일 파일 연속 쓰기 이벤트를 지연·병합하기 때문이었습니다.
- **수정 내용**:
  - [state.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/state.rs): `DocSession.missing` 추가(`observe_disk`에서 자동 해제).
  - [watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/watcher.rs): 재시도를 `0..4`(최초+3회=300ms)로 §6.2 일치, `schedule_recheck`로 디바운서 루프 밖 단일 대기열 실행, `spawn_writing_idle`에서 `writing.active` 중 250ms 이상 조용하면 1회 재검사해 FSEvents 지연 시에도 1초 안에 최종본 수렴, `was_missing`이면 같은 바이트 재생성도 변경 이벤트로 방출.
  - [commands.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/commands.rs), [app.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/app.js), [p1b_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/scripts/p1b_acceptance.py): `debug_report` 임시 파일+`rename` 원자적 기록, `emittedAt`·`receivedAt`·`renderedAt` 구간별 시각과 `missingCount` 기록, 마지막 쓰기 직후 기준(`app_latency <= 1.0s`)으로 정확 측정.
- **추가한 테스트**:
  - Rust 단위 테스트 3개: `unlink_then_recreate_within_retry_window_avoids_missing`, `rename_from_another_directory_updates_doc`, `recreate_with_same_bytes_after_missing_clears_missing`.
  - [p1b_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/scripts/p1b_acceptance.py): **④-b**(unlink → 100ms → 재생성), **④-c**(타 디렉터리 임시 파일 `os.replace`), **④-d**(삭제 → `Missing` → 같은 바이트 재생성 → `Missing` 해제) 추가 및 `--burst-seconds 120` 실측 통과(**14/14**, `app=0.77s poll=0.79s rust=0.45s ipc=0.04s dom=0.28s`).
- **커밋 해시**: `76bb966`, `32e2910`
- **미완료 부분**: Windows 실기 검증(macOS 환경 불가).

### A4. P3a 전 확인 항목 — SPEC §13 #3, #5, #8 (`997c93a`)
- **#3 Mermaid 패치 버전**: GitHub Advisory API(`api.github.com/advisories/GHSA-7rqq-prvp-x9jh`) 확인 결과 `GHSA-7rqq-prvp-x9jh`(CVE-2025-54881)은 `11.10.0`에서 수정되었고, 후속 11.x 보안 공지 9건(CSS/HTML 인젝션·프로토타입 오염·DoS)이 `11.15.0`·`11.16.1`에서 수정됨 → 11.x 최신 안정판 **`11.17.2`**로 고정.
- **#5 CSP `script-src 'self'` 검증**: 정적 검사(`eval()` 0건, Mermaid 내 브라우저 미도달 `Function("return this")` 폴백 4건) 및 실제 macOS WKWebView 앱(`tauri.conf.json` CSP 유지)에서 CM6 `6.0.2`·KaTeX `0.19.1`·highlight.js `11.12.0`·Mermaid `11.17.2`·svg-pan-zoom `3.6.2` 5개 라이브러리 동시 실행 시 **`securitypolicyviolation` 0건** 확인([p3a_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/scripts/p3a_acceptance.py) ⑧).
- **#8 원격 이미지 허용 방식**: **결정 필요**로 정리(임의 구현하지 않음).
  - **안 A(Rust 프록시, `mdlocal` 경유)**: §2.6.2 CSP 불변·세션별 강제·Referer/쿠키 미전송·SSRF/MIME/크기 제한 가능 ↔ HTTP+TLS 크레이트 추가에 따른 바이너리 크기 증가 및 사내 SSO 인증 이미지 제약.
  - **안 B(정적 CSP `img-src https:` + JS 차단)**: 크기 증가 없음 ↔ §2.6.2 충돌 및 2차 방어선 약화.
- **수정 내용**: [SPEC.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/SPEC.md) §1.2·§4.1·§12·§13 갱신, [VENDOR.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/vendor/VENDOR.md) 기록 및 공식 배포본 내장.
- **커밋 해시**: `997c93a`
- **미완료 부분**: #5 Windows WebView2 실기 확인, #8 최종 방식 결정.

### A5. P3a 렌더링 확장 — 하위 항목 1~5 전체 (`fe35fbf`, 문서 갱신 `088610a`)
1. **코드 블록 도구(§4.5)**:
   - [render.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/render.rs)에 `render.full_info_string = true`와 ammonia `code[data-meta]` 허용 추가, 골든([01-gfm.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/tests/render/01-gfm.html)) 갱신.
   - [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/enhance.js): highlight.js common 37언어 구문 강조(등록 언어만, 미등록은 `textContent`), 자체 줄 번호(`.code-ln`, 비선택), 복사 버튼, 30줄 초과 자동 접기/펼치기, 언어 라벨·`title="…"` 파일명 배지, ` ```diff ` 추가/삭제/hunk 줄 배경색.
2. **KaTeX 수식(§4.3)**:
   - [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/enhance.js): `[data-math-style]` 요소에 `katex.render(..., { displayMode, throwOnError: false, trust: false })` 호출(`auto-render` 미사용), `woff2` 폰트 20종 내장, 작성 중 마지막 블록 수식 유예.
3. **Mermaid(§4.4, §5.1, §5.2)**:
   - [diagram.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/diagram.js): `securityLevel: 'strict'`, 다이어그램별 오류 격리(오류 메시지·원문 `textContent`·"오류 복사"), LRU 캐시(키 = 원문 해시 + 테마 + 설정), 테마 전환 시 재렌더링, `svg-pan-zoom` 줌·팬·리셋·전체화면 모달·원문 보기, 적용 전 원본 SVG/`viewBox` 보관 기준 SVG/PNG 저장(`export_file`) 및 PNG 복사(`copy_png`, WKWebView `foreignObject` 캔버스 오염 시 `htmlLabels:false` 자동 폴백), 인쇄 전(`beforeprint` 및 `print_doc` 직전) 줌 리셋, 작성 중 마지막 블록 유예 및 오류 깜빡임 방지(1초 정지 시 확정).
   - [export.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/export.rs): `export_file`·`copy_png` 구현 및 4곳([build.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/build.rs), [main.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/main.rs), [main.json](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/capabilities/main.json), [mock-tauri.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/devtools/preview/mock-tauri.js)) 등록 완료.
4. **섹션 도구(§5.4), 변경 내역 하이라이트(§5.5), 표 복사(§4.6)**:
   - [anchor.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/anchor.rs)·[watcher.rs](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/src-tauri/src/watcher.rs): `changed_ranges`에 `"add"`(초록)/`"mod"`(노랑) 구분 추가.
   - [enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/enhance.js): H1~H3 hover/focus 섹션 복사(frontmatter 포함 절대 줄 번호)·앵커 링크 복사(`상대경로#h-slug`)·접기/펼치기(인쇄 시 자동 펼침), 변경 블록 하이라이트·개수 배지·토글·`F7`/`Shift+F7` 이동, 표 가로 스크롤 래퍼 + TSV/Markdown 복사.
5. **미니맵/목차(§3.3), 꼬리 추적(§5.2)**:
   - [index.html](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/index.html)·[app.css](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/app.css)·[enhance.js](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/enhance.js): CSS `grid-template-areas` 3단 레이아웃(`Cmd/Ctrl+Shift+\`, `<900px` 자동 접힘, 편집 모드 숨김), 목차(H1~H4, 스크롤 스파이), 미니맵(접힘 시 미생성, `id`/`href="#…"`/SVG `url(#…)`·`<use>`·`<marker>` 제거, `aria-hidden`+`inert`, 1MB 초과 간이 윤곽), 꼬리 추적 토글(위로 스크롤 시 자동 해제).
- **추가한 테스트**:
  - Rust 단위 테스트 5개 추가(`code_fence_title_meta_and_mermaid_class_are_preserved`, `changed_ranges_distinguish_add_and_mod`, `base64_decodes_valid_and_rejects_bad`, `png_roundtrip_decodes_to_rgba`, `sanitize_suggested_name_strips_paths`).
  - [p3a_acceptance.py](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/scripts/p3a_acceptance.py) 신설(11개 항목, macOS 실앱 검증 11/11 통과).
- **커밋 해시**: `fe35fbf` (구현·시험), `088610a` ([HANDOFF.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/docs/HANDOFF.md)·[plan-v3.2-additions.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/docs/plan-v3.2-additions.md) 갱신)
- **미완료 부분**: Windows 실기 확인, 1MB·30다이어그램 문서의 편집기 입력 지연 `< 50ms` 자동 실측, 원격 이미지 허용 버튼(§13 #8 결정 후).

---

## 2. 내장 라이브러리 표 ([VENDOR.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/vendor/VENDOR.md))

| 이름 | 버전 | 크기 (bytes) | SHA-256 |
|---|---|---:|---|
| `codemirror` (`codemirror.bundle.js`, 기존) | `6.0.2` | 386,939 | `4ddc0b38ce582b5d4c851c9f8764100403cd7a2e85ce9af35a4dc005381d543c` |
| `mermaid` (`mermaid/mermaid.min.js`) | `11.17.2` | 3,572,661 | `581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8` |
| `svg-pan-zoom` (`svg-pan-zoom/svg-pan-zoom.min.js`) | `3.6.2` | 29,784 | `9c8fc41b3359e699990766dd7a943595d234a80c880a90dfc14b920a273b99d8` |
| `@highlightjs/cdn-assets` (`highlight/highlight.min.js`) | `11.12.0` | 129,254 | `8ab71eb09c51f501e5e25157d9cff100e46cc29bcbfc744d0b746d451fca7f53` |
| `katex` JS (`katex/katex.min.js`) | `0.19.1` | 273,081 | `fa140498b8cfc8302cbe5e7cb1bdbc1f952bc38b3fa258ede09e73edbf9a74bc` |
| `katex` CSS (`katex/katex.min.css`) | `0.19.1` | 24,793 | `00e0b094171b07f58422075f469b4feac2b2f7bce1aeec943c08da4d697f4dcf` |
| `katex` 폰트 (`katex/fonts/*.woff2`, 20종) | `0.19.1` | ~303,000 (296 KiB) | 개별 20종 SHA-256은 [VENDOR.md](file:///var/folders/k6/d89mw19x1_xcr0zbvt0d6_200000gn/T/mdv-agy-p3a/ui/vendor/VENDOR.md)에 기록 (목록 해시 `32ed8c13…`) |

---

## 3. 전체 검증 결과 표

| 검증 명령 | 결과 | 주요 실측치 |
|---|---|---|
| `cd src-tauri && cargo test` | **PASS (45/45)** | 단위·골든 45/45 (신규 8건 포함) |
| `cd src-tauri && cargo tauri build --debug --bundles app` | **PASS** | `md-viewer.app` (56.07 MiB) |
| `python3 -I scripts/p1b_acceptance.py` (기본 20초) | **PASS (14/14)** | ④-b `0.11s(miss=0)`, ④-c `0.04s(miss=0)`, ④-d `0.07s(missing=False)`, ④ `app=0.21s(poll=0.22s)` |
| `python3 -I scripts/p1b_acceptance.py --burst-seconds 120` (2분) | **PASS (14/14)** | ④ `app=0.77s poll=0.79s rust=0.45s ipc=0.04s dom=0.28s`, 최상단 앵커 유지 |
| `python3 -I scripts/p2_acceptance.py` | **PASS (12/12)** | 왕복 바이트 보존, 충돌, 복구 사본, 붙여넣기 등 회귀 없음 |
| `python3 -I scripts/p3a_acceptance.py` | **PASS (11/11)** | 오류 5개 격리·정상 3개, 줌 전후 PNG 크기 동일(`207x556`), 테마 캐시 `3→6→6`, CSP 위반 `0건`, 1MB·30다이어그램 캐시 적중 `dom=410ms` (`< 500ms`) |

---

## 4. 남은 문제 / 결정 필요

- **결정 필요 — 원격 이미지 허용 방식 (SPEC §13 #8)**:
  - **안 A (권장, §2.6.2 부합)**: Rust 프록시(`mdlocal` 경유)로 원격 이미지를 받아 전달(CSP 불변, 세션별 허용 강제, Referer·쿠키 차단, 사설 IP/SSRF·MIME·크기 제한). 단, 경량 HTTP+TLS 크레이트(예: `ureq`) 추가에 따른 바이너리 증가와 사내 SSO 인증 이미지 미지원 여부를 확정해야 함.
  - **안 B**: 정적 CSP `img-src`에 `https:`를 열고 JS(`data-remote-src`)로만 차단(§2.6.2와 충돌).
- **남은 실측/환경 검증**:
  - Windows WebView2 실기 검증(P1a·P1b·P2·P3a, 특히 §13 #5 WebView2 CSP 및 Mermaid PNG 캔버스 내보내기).
  - SPEC §10 P3a ③의 1MB·다이어그램 30개 문서에서 **편집기 입력 지연 `< 50ms`** 별도 실측(외부 변경 반영 `< 500ms`는 `410ms`로 통과 확인).
  - SPEC §13의 남은 항목(#2 `yaml-rust2` RustSec, #6·#9~#12).
