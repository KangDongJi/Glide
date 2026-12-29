---
title: Glide 스펙
version: 3.2
status: P01~P11 구현, 플랫폼별 수용 검증 진행 중
updated: 2026-12-06
---

# Glide — Rust(Tauri 2) 기반 초경량 기술 문서 뷰어 & 에디터

대상 플랫폼은 macOS·Windows다. §0~§9는 제품 동작과 구현 계약, §10은 P01~P08 수용 기준, §14.1~§14.9는 P09~P11 규격과 수용 기준을 다룬다. 후속 기능의 규격은 §14.10~§14.16, 착수 순서는 [로드맵](docs/ROADMAP.md), 플랫폼별 결과와 남은 검증은 [인계 문서](docs/HANDOFF.md)에 있다.

제품 표시 이름은 **Glide**, 첫 화면의 소개 문구는 **기술 문서를 읽고 편집하는 마크다운 앱**이다. CLI 실행 파일 이름은 `glide`이며 Windows에서는 `glide.exe`를 사용한다. 기존 세션과 파일 연결을 유지하기 위해 번들 식별자 `dev.mdviewer.desktop`과 Windows 파일 연결 ProgID `dev.mdviewer.desktop.Markdown`을 사용한다. 이전 Windows 설치본에서 전환하는 절차는 [배포 안내](docs/RELEASE.md#windows)에 있다.

---

## 0. 목표, 비목표, 용어

**목표**
- macOS·Windows에서 개발 기술서, 아키텍처 설계서, AI 에이전트가 작성 중인 `.md`를 **빠르게 열고, 안정적으로 보고, 데이터 손실 없이 가볍게 고치는** 네이티브 앱.
- **Node/npm 없이** Rust 도구만으로 빌드한다. UI는 정적 HTML/CSS/JS 파일이며 Tauri가 실행 파일에 내장한다.
- AI가 파일을 연속으로 쓰는 동안에도 화면이 흔들리지 않고, 보던 문단이 유지되어야 한다.

**비목표**
- 실시간 공동 편집, 클라우드 동기화, WYSIWYG 편집
- 플러그인 시스템
- Linux 공식 지원 (동작할 수는 있으나 검증 대상이 아님)
- 사용자 요청 없는 업데이트 설치(§9.4)

**빌드 명령의 의미**
| 명령 | 결과 | 용도 |
|---|---|---|
| `cargo tauri dev` | 개발 실행 (UI 파일 변경 시 반영) | 개발 |
| `cargo tauri build --bundles app,dmg` / `cargo tauri build --bundles nsis` | macOS 앱·DMG / Windows NSIS 설치기 | 배포 |
| `cargo build --release --features custom-protocol` | 실행 파일만 (번들·설치기 없음) | CI 컴파일 확인 |

`tauri-cli`는 `cargo install tauri-cli --version "^2" --locked`로 설치한다. npm 패키지는 쓰지 않는다.

**용어**
- **워크스페이스 루트**: 트리·검색·감시·로컬 자원 접근이 허용되는 최상위 폴더. 동시에 하나만 활성화된다.
- **문서 세션**: 열려 있는 문서 하나의 상태. `docId`로 식별한다 (§2.7).
- **revision**: 편집기 내용이 바뀔 때마다 1씩 늘어나는 정수. JS가 관리한다.
- **diskHash**: 디스크 원본 **바이트**의 해시 (BLAKE3).

---

## 1. 기술 스택

### 1.1 Rust 크레이트

| 크레이트 | 용도 | 비고 |
|---|---|---|
| `tauri` 2.x, `tauri-build` 2.x | 창·WebView·IPC·자원 내장·번들 | `withGlobalTauri: true` (npm 없이 `window.__TAURI__` 사용) |
| `tauri-plugin-single-instance` | Windows 두 번째 실행의 인수 전달 | Windows 대상만 등록 |
| `tauri-plugin-dialog` | 열기·저장 대화상자 | Rust 명령에서 호출 |
| `tauri-plugin-opener` | 외부 링크, Finder/탐색기에서 보기 | Rust 명령에서 호출 |
| `comrak` | GFM 파싱·렌더링 | 1.2.0 (설정과 골든 출력은 §4.1) |
| `notify` + `notify-debouncer-full` | 디렉터리 감시, 디바운스 | 이벤트는 "다시 읽어 확인하라"는 신호로만 사용 (§6.2) |
| `ignore` | 트리 스캔·검색·감시 대상 필터 (`.gitignore` 존중) | 감시자에는 자동 적용되지 않으므로 이벤트 경로를 직접 필터 |
| `serde`, `serde_json` | 명령 인자·이벤트 페이로드 | |
| `yaml-rust2` | Frontmatter 파싱 | 0.11.1. 유지보수·공지 확인은 §13 |
| `ammonia` | 렌더링 HTML 정화 | |
| `similar` | 외부 변경 Diff, 스크롤 앵커의 줄 대응 | |
| `encoding_rs` | UTF-8 외 인코딩 처리 | 엄격 디코딩 (§6.3) |
| `blake3` | 원본 바이트 해시 | |
| `arboard` + `png` | 클립보드 이미지 읽기·쓰기 (RGBA ↔ PNG) | `arboard::ImageData`는 RGBA 픽셀이므로 PNG 변환은 `png`로 |
| `sqlparser` | SQL DDL → ERD 모델 (P06) | 구문 파서일 뿐이므로 의미 해석은 직접 (§4.7) |
| `ureq` 2.x | 원격 이미지 프록시 HTTP 요청 | TLS 포함, `OnceLock`으로 `Agent` 재사용 (§2.4) |
| `tokio` (`sync`) | 문서별 저장 대기열 응답 채널(`oneshot`) | 저장 직렬화(§6.1) |
| `chrono` | 복구 사본 날짜, 붙여넣기 시각, 타임라인 시각 | |
| `uuid` (`v4`) | 임시 파일명 생성 | 저장·세션·자체 보고서 원자적 교체 |
| `url` + `percent-encoding` | URL 검증, 링크·프로토콜·외부 편집기 경로 인코딩 | §2.4, §14.3 |
| `windows-sys` | Windows `ReplaceFileW` 호출 | Windows 대상만 등록 (§6.1.2) |

창 아이콘은 번들 아이콘을 사용한다.

### 1.2 내장 프론트엔드 라이브러리

앱은 `ui/vendor/`에 포함된 배포본을 로드한다. 외부 스크립트는 앱 권한으로 실행되므로 제품 UI에서 CDN을 사용하지 않는다.
- 구문 강조·수식·다이어그램 라이브러리는 해당 블록을 표시할 때 로드한다. 문서를 활성 탭으로 열 때는 편집기 번들 로드와 문서 읽기를 병렬로 시작한다.
- 파일은 공식 배포본을 한 번 내려받아 커밋한다. npm은 쓰지 않는다.
- `ui/vendor/VENDOR.md`에 출처 URL, 버전, SHA-256, 라이선스를 기록한다.
- 프로토타입(`prototypes/`)만 CDN을 쓴다.

| 라이브러리 | 용도 | 단계 | 비고 |
|---|---|---|---|
| `mermaid` | 다이어그램·ERD | P04 | **`11.17.2` 고정**. 출처·해시는 [내장 라이브러리 목록](ui/vendor/VENDOR.md) 참고 |
| `svg-pan-zoom` | 줌·팬 | P04 | **`3.6.2` 고정** |
| `highlight.js` | 구문 강조 | P04 | **`@highlightjs/cdn-assets` `11.12.0` 고정** (common 37언어 빌드) |
| `KaTeX` (JS·CSS·**폰트**) | 수식 | P04 | **`0.19.1` 고정**, `woff2` 폰트 20종을 `ui/vendor/katex/fonts/`에 그대로 내장 |
| **CodeMirror 6** (단일 ESM 번들) | 편집기 | P03 | **`6.0.2` 고정**, 아래 참고 |

**편집기 구성**
- CM6와 블록 편집에 필요한 Markdown 파서를 하나의 ESM 번들(`ui/vendor/codemirror.bundle.js`)에 고정한다. 구성 모듈의 출처·버전·해시는 내장 라이브러리 목록에 기록한다(npm 미사용).
- 뷰어와 편집기는 같은 우측 미니맵 패널을 사용한다(§3.3).
- 편집기는 `editor.js`의 공통 인터페이스 뒤에 둔다: `init/load/dispose/detachIfState/getValue/setValue/snapshot/revealLine/getTopLine/getCursorLine/insertAtCursor/replaceValue/select`.
- 번들을 불러오지 못하면 `<textarea>` 폴백을 쓴다(줄 번호, 탭 들여쓰기만).

---

## 2. 아키텍처

### 2.1 디렉터리 구조

```
Glide/
├─ src-tauri/
│  ├─ Cargo.toml
│  ├─ build.rs              # tauri_build + 앱 명령 매니페스트 (§2.6)
│  ├─ tauri.conf.json       # frontendDist="../ui", CSP, 번들, 파일 연결
│  ├─ tauri.windows.conf.json # Windows 전용 ProgID 파일 연결 오버라이드 (§9.2)
│  ├─ capabilities/
│  │  └─ main.json          # main 창에 허용할 명령·창 권한
│  ├─ icons/                # cargo tauri icon 산출물
│  ├─ tests/render/         # comrak + ammonia 골든 테스트 (§2.3)
│  ├─ examples/render_md.rs # 브라우저 미리보기 샘플 생성기
│  └─ src/
│     ├─ main.rs            # Builder, 플러그인, 명령 등록, RunEvent 처리
│     ├─ native_menu.rs     # 플랫폼 메뉴와 단축키 (§3.1, §7)
│     ├─ state.rs           # 앱·워크스페이스·문서 세션 상태 (§2.7)
│     ├─ commands.rs        # #[tauri::command] 진입점 (얇게 유지)
│     ├─ open_queue.rs      # 모든 "열기" 요청의 단일 경로 (§8.1)
│     ├─ render.rs          # comrak, ammonia 정화, 체크박스 AST 판정
│     ├─ frontmatter.rs     # YAML frontmatter 파싱·제한 (§4.2)
│     ├─ paths.rs           # 경로 정책 (§2.6.3)
│     ├─ protocol.rs        # mdlocal:// 로컬 자원 핸들러
│     ├─ fileio.rs          # 인코딩·개행·BOM 판별, 안정 읽기
│     ├─ edit.rs, save.rs, paste.rs # 편집 명령, 저장 큐, 파일 교체·복구, 이미지 붙여넣기 (§6.1, §6.4)
│     ├─ remote.rs          # 허용된 원격 이미지 가져오기 (§2.4)
│     ├─ watcher.rs         # 감시, 재검사, 작성 중 추적
│     ├─ anchor.rs          # 리로드 시 줄 대응 (§5.3)
│     ├─ tree.rs, search.rs # 트리 스캔, 전체 검색·링크 인덱스
│     ├─ gitdiff.rs, export.rs # Git 변경 표시와 내보내기
│     ├─ erd.rs             # DDL → ERD 모델 (P06)
│     ├─ timeline.rs, task.rs, external_editor.rs # 에이전트 문서 도구 (§14.1–§14.3)
│     ├─ tabs.rs            # 문서 탭 활성화와 닫기 (§14.5)
│     └─ session.rs         # 최근 파일·폴더, 창·패널·스크롤, 루트별 탭 상태
├─ ui/                      # 정적 프론트엔드 (frontendDist)
│  ├─ index.html, app.css, agent-tools.css, flowchart.css, tabs.css, icon.png
│  ├─ startup.js, app.js, viewer.js, enhance.js, tree.js
│  ├─ editor.js, editing.js, find-pattern.js, p4.js, p5.js, app-selftest.js
│  ├─ diagram.js, erd.js, flowchart.js, agent-tools.js, tabs.js
│  └─ vendor/               # 내장 라이브러리 + VENDOR.md
├─ devtools/preview/        # 브라우저 미리보기 서버·모의 Tauri API·샘플 문서
├─ prototypes/              # 브라우저용 UI 프로토타입 (CDN 사용, 제품 코드 아님)
├─ packaging/icon/          # 아이콘 원본·재생성 스크립트 (§9.1)
└─ docs/                    # 개발 인계, 검증 절차, 로드맵, 배포 안내
```

### 2.2 실행 모델
- Tauri 런타임이 이벤트 루프를 소유한다. 렌더링·검색·파일 I/O·DDL 파싱 등 비용이 큰 명령은 비동기 진입점과 `tauri::async_runtime::spawn_blocking`을 사용한다.
- 상태는 `app.manage()`로 등록한다. 현재 워크스페이스와 문서 상태는 `AppState`의 `Mutex`로 보호한다. 문서별 잠금 안에서 디스크 기준본과 변경 기록을 같은 순서로 갱신한다. 외부 변경의 HTML 렌더링은 문서별 잠금을 해제한 뒤 실행한다. 저장 요청은 문서별 `SaveQueue`로 직렬화한다(§6.1).
- Rust → UI 통지는 `main` 창 대상 이벤트(`emit_to`)로 보낸다. 문서 범위 이벤트(`doc://*`) 페이로드에 `docId`를 넣는다. 앱·워크스페이스·검색 범위 이벤트(`open://request`, `workspace://*`, `search://*`)에는 `docId`가 없다.
- **렌더링 합치기**: 편집 미리보기 요청은 JS가 문서별 `rendering`/`previewPending`과 `rev`로 직렬화·합치기하고, Rust는 `spawn_blocking`에서 렌더링한다. `mdlocal` 프로토콜 핸들러도 `spawn_blocking` 풀에서 비동기 처리한다.

### 2.3 렌더링 파이프라인

```
원본 바이트
 → 디코딩 (§6.3) → 원문 String (줄바꿈은 LF로 정규화한 편집용 사본, 원래 개행 정보는 따로 보존)
 → comrak.parse_document(원문 전체)
     · front_matter_delimiter="---" → AST의 FrontMatter 노드에서 YAML 원문 추출 → frontmatter.rs(yaml-rust2)
     · 원문 전체를 한 번에 파싱하므로 sourcepos의 줄 번호가 파일 줄 번호와 일치
 → HTML 렌더링 (sourcepos 켬, unsafe 끔)
 → ammonia (허용 목록 §2.6.4, OnceLock으로 Builder 재사용, 상대 URL 통과)
 → 응답: DocLoaded{ ..., html, frontmatter, lineCount } / Preview{ docId, rev, html, frontmatter }
 → UI(app.js)가 상대 이미지 src를 mdlocal URL로, 원격 이미지는 차단 또는 프록시 URL로 재작성 (§2.4)
```

- frontmatter 값은 **구조화 데이터로 전달하고, JS는 `textContent`로만 삽입**한다(HTML 문자열 조립 금지).
- 렌더링 출력 계약(콜아웃 클래스, 수식 `data-math-style`, 헤더 앵커, 체크박스, `data-sourcepos`)은 **ammonia 처리 후** 결과를 골든 파일 테스트(`tests/render/*.md` ↔ `*.html`)로 고정한다.
- Mermaid·KaTeX·구문 강조는 WebView에서 처리한다. 내용이 바뀌지 않은 다이어그램은 캐시한 SVG를 재사용한다. **캐시 키 = 원문 해시 + 테마 + Mermaid 설정**(테마를 바꾼 뒤 이전 색상이 남지 않도록).

### 2.4 신뢰 경계와 URL 표

| 용도 | 논리 이름 | macOS (WKWebView) | Windows (WebView2) | 허용 |
|---|---|---|---|---|
| 앱 UI·내장 라이브러리 | Tauri 기본 자원 | `tauri://localhost/…` | `http://tauri.localhost/…` | 스크립트 실행, IPC |
| 문서 로컬 자원(이미지 등) | `mdlocal` | `mdlocal://localhost/<grant>/<상대경로>` | `http://mdlocal.localhost/<grant>/<상대경로>` | **이미지만** (`img-src`). 스크립트·프레임·탐색 불가 |
| 외부 링크 | — | 시스템 브라우저 | 시스템 브라우저 | WebView 안 탐색 금지 |

- **`useHttpsScheme`은 기본값 `false`로 고정**한다. Windows에서 WebView가 보는 이미지 URL은 `http://mdlocal.localhost/…`이고, 핸들러는 이를 `mdlocal://localhost/…` 형태로 받는다(경로 `/<grant>/<상대경로>`는 동일).
- `cargo tauri dev`는 정적 `frontendDist`를 내장 개발 서버(`http://127.0.0.1` 또는 `localhost`)로 제공한다. 이 origin은 **개발 실행에서만** 탐색을 허용한다(`tauri::is_dev()`).
- 앱은 URL을 하드코딩하지 않는다. Rust가 시작할 때 OS별 base URL을 계산하고(`cfg`) 렌더러와 JS(`window.__MDV__.localBase`)에 같은 값을 준다.
- `<grant>`는 워크스페이스 루트를 열 때 발급하는 임의 토큰이다. 루트가 바뀌면 이전 토큰은 즉시 무효가 되므로, 이전 루트의 자원 접근도 끝난다.
- `mdlocal` 핸들러가 지키는 것:
  - **GET만** 허용
  - 경로는 퍼센트 디코딩을 **한 번만** 하고, 경로 정책(§2.6.3)을 통과한 **기존 파일**만 응답
  - MIME은 확장자 허용 목록(png, jpg, jpeg, gif, webp, svg, avif, bmp, ico)으로만 정함
  - SVG는 `Content-Type: image/svg+xml`로 `<img>`에서만 쓰이게 하고, 응답에 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`과 `X-Content-Type-Options: nosniff`를 붙임
- **원격 이미지**(http/https)는 기본 차단한다. 문서 상단 배너의 "이 문서의 원격 이미지 보기"를 누를 때만 해당 문서 세션에서 허용한다(추적 픽셀 방지).
  - **원격 이미지 프록시**: WebView는 외부로 직접 요청하지 않는다. 허용한 문서의 원격 이미지는 `mdlocal` 경로 `/r-<grant>/<docId>/<퍼센트 인코딩 URL>`로 바꾸고, Rust(`remote.rs`, `ureq` 2.x)가 받아 전달한다. 세션의 `allow_remote`가 켜진 문서만 응답하고, 문서를 다시 열면 다시 차단된다.
  - **SSRF 방어**: 연결할 모든 해석 주소가 공인 주소일 때만 연결(루프백·사설·링크로컬·클라우드 메타데이터·CGNAT·멀티캐스트·문서용·IPv4 매핑 차단, 해석 단계 검사로 DNS 재바인딩 방지). 리다이렉트는 직접 따라가며 매번 재검사(최대 3회). 시간 제한 10초, 크기 상한 10MB. 응답 본문 **매직 바이트**로 이미지 종류 판정(서버 Content-Type 불신). http/https만, URL 안 사용자 정보 거부, 쿠키·인증 헤더·Referer 미전송. 응답에는 로컬 이미지와 같은 `nosniff`·`default-src 'none'` 헤더를 붙인다.

### 2.5 IPC 계약

**공통 규칙 (범위별·순서 판정)**
- **앱·워크스페이스 범위**(`app_ready`, `open://request`, `workspace://tree`, `workspace://status`, `search://*`): `docId` 없음.
- **문서 열기**(`open_doc`, `open_in_root`, `open_link`): JS가 열기·탭 전환을 직렬화하고 `openSeq`로 늦은 응답을 판별한다. 응답의 `docId`를 새 탭에 넣거나 기존 탭을 선택한다. 세션 복원과 새 문서 자동 열기는 배경 탭으로 열 수 있다. 배경 열기의 HTML과 frontmatter는 null이며 첫 활성화 때 렌더링한다.
- **기존 문서 갱신**(`render_preview`, `save_doc`, `resolve_conflict`, `paste_image`, `doc://*` 이벤트): `docId`가 들어가며, JS는 열린 탭의 `docId`로 응답과 이벤트를 보낸다. 닫힌 탭의 응답은 버린다. 편집 미리보기·저장은 JS 편집 순번 `rev`, 디스크 상태 갱신은 Rust 단조 순번 `version`으로 늦은 응답을 걸러낸다(§2.7).
- **취소 가능한 검색 작업**(`search_workspace`, `cancel_search`): JS가 `reqId`를 부여하며, 새 요청이 시작되거나 취소되면 이전 `reqId`의 결과는 버린다.
- `DocLoaded` = `{docId, viewKey, rootGen, replacedDocId?, name, rel, dirRel, grant, html, frontmatter, diskHash, text, textInfo, lineCount, modifiedAt?}`. `Opened`는 `DocLoaded` 또는 `{docId, alreadyOpen: true}`다. 전체 경로는 UI에 주지 않는다. `viewKey`는 같은 파일의 표시 설정을 복원하는 경로 기반 불투명 ID다.
- `RecoveryItem` = `{id, name, date}`. 복구 목록과 오류 응답에는 전체 파일 경로를 넣지 않는다.
- `dialog`·`opener` 플러그인은 JS에서 직접 부르지 않고 **Rust 명령 내부에서만** 호출한다.
- 오류는 `{ code, message }` 형식이다. `code`: `ConflictDisk`, `EncodingUnrepresentable`, `MixedEol`, `ReadOnly`, `Superseded`, `PathDenied`, `NotFound`, `TooLarge`, `AlreadyExists`, `Cancelled`, `ClipboardUnavailable`, `InvalidInput`, `InvalidChoice`, `InvalidDialect`, `NoTables`, `ReplacePartial`, `RootSwitchRequired`, `TabLimit`, `TaskMismatch`, `TaskUnavailable`, `EditorOpenFailed`, `MenuError`, `IoError`.

**명령 (JS → Rust, `invoke`)**

| 명령 | 단계 | 호출 주체·신뢰 입력 | 인자 | 응답 | 비고 |
|---|---|---|---|---|---|
| `app_ready` | P01 | 앱 초기화 | — | `{localBase, platform, pending: OpenRequest[], selftest, p2Case?, p11Case?, recoveries: RecoveryItem[]}` | 준비 전환과 초기 대기열 인출을 한 임계 구역에서 수행 (§8.1) |
| `open_doc` | P01/P11 | OS·대화상자 요청 ID | `requestId`, `allowRootSwitch?`, `replaceDocId?` | `Opened` | 루트 전환 확인이 필요하면 요청 ID를 남기고 `RootSwitchRequired` 반환 |
| `open_folder` | P02/P11 | OS·대화상자 요청 ID | `requestId`, `allowRootSwitch?` | `{rootName, rootGen, switched}` | 다른 루트로 전환할 때만 문서 세션 정리·감시 교체 |
| `open_in_root` | P02/P11 | 트리 클릭·배경 복원 | `rel`, `replaceDocId?`, `background?` | `Opened` | 루트 기준 상대 경로, 현재 루트 안만 허용 |
| `open_link` | P01/P11 | 문서 링크 클릭 | `docId`, `href`, `replaceDocId?` | `Opened` | 현재 문서 기준(선행 `/`는 루트 기준), 현재 루트 안만 허용 |
| `activate_doc` | P11 | 탭 전환 | `docId`, `render`, `fromText?` | `Activated{docId, version, diskHash, writing, missing, text?, textInfo?, html?, frontmatter?, lineMap?}` | §14.5 |
| `close_doc` | P11 | 탭 닫기 | `docId` | `()` | 열린 문서 세션과 경로 인덱스를 정리 |
| `pick_open` / `pick_folder` | P02 | 버튼·단축키 | — | `()` | Rust 대화상자 승인 후 `open://request`로 전달 |
| `set_native_menu_state` | P07 | 문서·편집 모드 전환 | `hasDoc`, `editEnabled`, `editing` (bool) | `()` | 네이티브 메뉴의 문서 항목 활성화와 편집 전환 문구를 맞춘다. |
| `set_show_hidden` | P05 | 트리 토글 | `show: bool` | `()` | 숨김 폴더 표시 전환 후 `workspace://tree`·`workspace://links-updated` 재송신 |
| `render_preview` | P03 | 편집기 입력 | `docId`, `rev`, `text` | `{docId, rev, html, frontmatter}` | 문서별 최신 `rev`만 채택 |
| `mark_edited` | P03/P09 | 편집기 첫 변경·모드 전환 | `docId`, `rev`, `editing?` | `()` | `editing` 생략 시 `edited_rev` 갱신, 지정 시 읽기·편집 모드만 동기화 |
| `save_doc` | P03 | 저장 | `docId`, `rev`, `text`, `baseHash`, `options?` | `Saved{docId, rev, diskHash, textInfo, version, modifiedAt?}` | 문서별 직렬 저장 큐 (§6.1) |
| `save_doc_as` | P03/P11 | 다른 이름으로 저장 | `docId`, `rev`, `text`, `options?` | `Opened` 또는 `null` | 루트 안은 저장하고 탭 교체, 루트 밖은 새 파일만 저장 |
| `recover_doc` | P03 | 충돌 상태 닫기 | `docId`, `text` | `RecoveryItem` | 복구 사본 생성(전체 경로 비노출) |
| `reveal_recovery` | P03 | 복구 목록 확인 | `id` | `()` | 선택한 복구 사본을 OS 파일 탐색기에서 표시 |
| `resolve_conflict` | P03 | 충돌 해결 | `docId`, `rev`, `choice`, `text`, `expected?` | `Disk{docId, diskHash, text, textInfo, diff?, version}` | `choice`: `inspect`/`showDiff`/`takeDisk`/`keepMine` (§6.1.3) |
| `paste_image` | P03 | 편집기 붙여넣기 | `docId`, `rev`, `insertAt` | `{docId, rev, insertAt, markdown}` | §6.4 |
| `copy_png` | P04 | 다이어그램 복사 | `pngBase64` | `()` | 디코드해 RGBA로 클립보드 쓰기 |
| `export_file` | P04/P08 | 다이어그램·단일 HTML 저장 | `kind`, `suggestedName`, `dataBase64` | `{name}` | 대화상자 승인 필수(`svg`/`png`/`html`), 저장된 파일명만 반환 |
| `ddl_to_erd` | P06 | SQL ERD 토글 | `sql`, `dialect?` | `ErdResult{dialect, tables, relations, unsupported, mermaid}` | Rust ERD 모델 + `erDiagram` 원문, 입력 상한 2MB (§4.7) |
| `open_external` | P01 | 외부 링크 | `url` | `()` | `http`, `https`, `mailto`만 |
| `font_install` | — | 설정의 글꼴 설치 버튼 | `font` (`nanum-gothic`/`nanum-square`/`nanum-myeongjo`) | `{files, alreadyInstalled, registered}` | 고정 URL·SHA-256 검증 후 사용자 글꼴 폴더에 설치(§6.5). URL·경로 인자 없음 |
| `check_app_update` | — | 앱 시작·자동 확인 시각·설정의 업데이트 확인 | `mode` (`status`, `scheduled`, `manual`) | `{enabled, downloadOnly, version?, completed?, nextCheckIn}` | 저장된 결과 조회, 7일 주기 확인 또는 수동 확인(§9.4). `nextCheckIn`은 초 단위다 |
| `download_app_update` / `install_app_update` | — | 지금 업데이트 / 편집 확인을 마친 뒤 | `version`, 다운로드 진행 채널 | `()` | 확인한 버전을 내려받아 서명을 검증한 뒤 설치한다(§9.4) |
| `download_release_installer` / `open_release_download_folder` | — | 설치 파일 자동 다운로드 / 다운로드 폴더 열기 | 다운로드의 `version`과 진행 채널 / — | `()` | GitHub에서 확인한 설치기만 사용자 다운로드 폴더에 저장한다. 폴더 열기는 OS가 지정한 다운로드 폴더를 대상으로 한다(§9.4) |
| `open_in_editor` | P09 | 외부 편집기 | `docId`, `line`, `editor` | `()` | 경로 전달 없이 열린 문서를 지정 줄(`1..=lineCount` 제한)에서 열기 (§14.3) |
| `toggle_task` | P09 | 읽기 모드 체크 변경 | `docId`, `line`, `col`, `expected`, `baseHash` | `TaskSaved{docId, diskHash, text, html, frontmatter, textInfo, version, modifiedAt?}` | §14.2 |
| `set_code_language` | 뷰어 | 읽기 모드 코드 언어 변경 | `docId`, `line`, `col`, `language`, `baseHash` | `TaskSaved`와 같은 문서 저장 결과 | §4.5 |
| `timeline_list` / `timeline_diff` / `timeline_text` | P09 | 변경 기록 | `docId` / `docId`, `fromSeq`, `toSeq` / `docId`, `seq` | `Entry[]` / `{docId, diff}` / `{docId, seq, text}` | §14.1 |
| `print_doc` | P01 | 인쇄 | — | `()` | 네이티브 인쇄 대화상자 (WKWebView `window.print()` 무시 대응) |
| `reveal_path` | P07 | 트리·로컬 파일 | `rel` | `()` | 현재 워크스페이스 안 경로만 파일 탐색기에서 표시 |
| `copy_tree_item` | P07 | 트리 파일 복사·절대 경로 복사 | `rel`, `rootGen`, `asFile` | `()` | 현재 루트의 기존 항목만 검증하고, Markdown 파일 목록 또는 파일·폴더의 절대 경로를 OS 클립보드에 기록 |
| `allow_remote_images` | P04 | 원격 이미지 배너 | `docId` | `{base}` | 해당 문서 세션만 원격 이미지 허용. `base` = `<mdlocal>/r-<grant>/<docId>/` (§2.4) |
| `create_doc` | P07/P11 | 트리 새 문서 | `dirRel`, `name`, `replaceDocId?` | `Opened` | 현재 루트 안 배타 생성(`create_new`) 후 열기 |
| `search_workspace` / `cancel_search` | P07 | 전체 검색 | `reqId`, `query` / `reqId` | `()` | 경량 역색인 + 스트리밍(`search://result`, `search://done`), 취소·교체 가능. 완료 이벤트의 `indexLimited`로 색인 한도 안내 |
| `session_load` / `session_save` / `session_open_recent` | P07 | 시작·종료·상태 변경·최근 열기 | — / `{patch: SessionPatch}` / `id` (`"last"` 포함) | `SessionView` / `()` / `OpenRequest` | 최근 파일·폴더, 창·패널·스크롤 앵커·테마·외부 편집기·루트별 탭(전체 경로는 Rust만 보관) |
| `session_remove_recent_folder` | P07 | 최근 작업 폴더 메뉴 | `id` (불투명 폴더 ID) | `()` | 활성 폴더는 제외하고 최근 폴더 기록만 삭제. 이미 없는 항목은 성공 처리 (§8.2) |
| `get_backlinks` | P08 | 링크 패널·문서 열기 | `rel` | `BacklinksResult{rel, items, indexedDocs, indexLimited}` | 현재 문서를 가리키는 출처 문서·줄·앵커 목록(역색인 확장) |
| `check_broken_links` / `cancel_link_check` | P08 | 링크 패널 깨진 링크 검사 | `reqId` | `BrokenLinksResult{reqId, cancelled, totalDocs, items, indexLimited}` / `()` | 존재하지 않는 파일·앵커(`#h-…`)·루트 밖 링크 검사, 취소 가능 |
| `git_doc_diff` | P08 | 문서 열기·저장·외부 변경 | `docId` | `GitDiffResult{available, status, added, modified, deleted}` | Git에서 로컬 객체·경로만 조회하고, `HEAD` 원본과 작업 트리 문서를 Rust에서 비교한다(§5.5). |
| `prepare_export_html` | P08 | 단일 HTML 내보내기 | `docId`, `title`, `bodyHtml`, `hasMath` | `PreparedHtml{html, embeddedImages, skippedImages}` | 스크립트·`mdlocal`·grant·절대 경로 제거, 로컬 이미지 data URI·KaTeX CSS/woff2 폰트 내장(라이트 기본) |
| `debug_report` / `debug_unpermitted` | P01 | 디버그 자체 보고서·권한 거부 시험 | `report` / — | `()` / `&str` | `debug_report`는 릴리스에서 무시. `debug_unpermitted`는 capability에서 의도적 제외 |

**이벤트 (Rust → JS, `emit_to("main")`)**

| 이벤트 | 범위 | 페이로드 |
|---|---|---|
| `menu://action` | 앱 | Rust 네이티브 메뉴의 동작 ID 문자열. 창 닫기와 종료는 OS 창 닫기 경로를 사용한다(§3.1). |
| `doc://external-change` | 문서 | `{docId, diskHash, text, version, html, frontmatter, lineMap, changedRanges, textInfo, modifiedAt?}` (디버그 빌드에는 이벤트 발행 시각 `emittedAt`과 감시·읽기·렌더링 계측 `timing` 포함). 배경 탭의 `text`·`html`·`frontmatter`·`lineMap`·`changedRanges`는 `null`로 보내고 활성화할 때 계산한다. |
| `doc://conflict` | 문서 | 위 `ExternalChange`와 동일 구조 (편집 중·저장 중 외부 변경 시) |
| `doc://missing` | 문서 | `{docId, message}` (삭제·이름 변경) |
| `doc://timeline` | 문서 | `{docId, entry, replaced}`, 원문은 포함하지 않음 (§14.1) |
| `doc://writing` | 문서 | `{docId, active: bool}` (§5.2) |
| `doc://status` | 문서 | `{docId, message}` (읽기 재시도·오류 상태) |
| `workspace://tree` | 워크스페이스 | `{rootName, rootGen, nodes, truncated}` |
| `workspace://status` | 워크스페이스 | `string` (감시 시작 실패 등) |
| `workspace://new-documents` | 워크스페이스 | `{rootGen, paths}`. 자동 열기 후보인 루트 기준 상대 경로 최대 3개. |
| `open://request` | 앱 | `OpenRequest{requestId, name, folder}` (§8.1) |
| `search://result` / `search://done` | 검색(P07) | `{reqId, hits}` / `{reqId, total, truncated, cancelled}` |
| `workspace://links-updated` | 워크스페이스(P08) | `{}` (감시·저장·숨김 폴더 토글·새 문서 생성·감시 오류 무효화 신호 → 백링크·깨진 링크 갱신) |

### 2.6 보안 모델

#### 2.6.1 권한 (capability)
- `build.rs`에서 앱 명령 매니페스트에 자체 명령 53개를 명시하고, `capabilities/main.json`에서 권한 거부 시험용 `debug_unpermitted`를 제외한 52개를 `main` 창에만 허용한다. 매니페스트에 없는 명령은 호출할 수 없다.
- WebView에는 `dialog`·`opener` 플러그인 권한을 부여하지 않는다(Rust 명령 내부에서만 네이티브 호출, §2.5). 창 제어를 위한 최소 권한(`core:default`, `core:window:allow-{destroy,close,show,minimize,start-dragging,toggle-maximize}`)만 허용한다.
- 파일 시스템 플러그인(`tauri-plugin-fs`)은 **쓰지 않는다.** 모든 파일 접근은 경로 정책을 거치는 자체 명령으로만 한다.

#### 2.6.2 CSP (`tauri.conf.json` → `app.security.csp`)
```
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: mdlocal: http://mdlocal.localhost;
font-src 'self';
connect-src ipc: http://ipc.localhost;
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```
- `img-src`는 macOS(`mdlocal:`)와 Windows(`http://mdlocal.localhost`)의 로컬 자원 출처를 함께 선언한다(`https://mdlocal.localhost`는 `useHttpsScheme=false` 고정이므로 제외). 원격 이미지 허용은 CSP를 바꾸지 않는다. Rust가 원격 이미지를 받아 `mdlocal`로 다시 제공한다(§2.4).
- Mermaid가 인라인 스타일을 쓰므로 `style-src 'unsafe-inline'`이 필요하다. 스크립트에는 `'unsafe-inline'`과 `'unsafe-eval'`을 허용하지 않는다(CM6·KaTeX·highlight.js·Mermaid·svg-pan-zoom 모두 CSP 위반 0건 확인).

#### 2.6.3 경로 정책

| 동작 | 규칙 |
|---|---|
| **기존 파일 읽기** (문서, 이미지) | 문서 위치 기준으로 상대 경로를 결합 → `canonicalize` → 결과가 활성 루트의 정규 경로 **안**인지 경로 구성요소 단위로 비교 |
| **열린 문서의 체크박스 변경** | 열린 세션 경로와 현재 바이트 해시를 확인한 뒤 §6.1.1에 따라 변경 |
| **외부 편집기로 문서 열기** | 열린 세션 경로를 다시 확인하고 Rust에서 지정 편집기와 줄을 조합 (§14.3) |
| **새 파일 생성** (붙여넣기 이미지, 새 문서) | **부모 디렉터리**를 `canonicalize`해서 루트 안인지 검증 → 파일명 검증 (구분자·`..`·예약 이름·제어문자 금지) → `create_new`(배타 생성) |
| **대화상자가 승인한 경로** (열기, 다른 이름으로 저장, 내보내기) | 사용자가 직접 고른 경로이므로 루트 밖이어도 허용. 해당 동작 한 번에만 유효 |
| **루트 전환** (폴더 열기, 루트 밖 파일 열기) | 새 루트를 정하고 grant 토큰을 재발급. 이전 루트의 감시와 자원 접근 종료 |
| **심볼릭 링크 / Windows junction** | 따라가되 **최종 정규 경로가 루트 안일 때만** 허용. 트리 스캔은 링크를 따라가지 않음(순환 방지) |

검사부터 실제로 열 때까지 사이에 링크 대상이 바뀌는 경쟁은 완전히 막을 수 없다. 경로를 정규화하고 파일 접근 직전에 루트 안인지 다시 확인한다. 열린 핸들 기준 재확인 범위는 §13에 있다. 이 앱의 위협 모델은 "악성 문서"이고 "로컬 공격자"는 아니라는 점을 명시해 둔다.

#### 2.6.4 콘텐츠 정화
- comrak `render.unsafe`(Rust 필드 `r#unsafe`)는 끈다. ammonia 허용 목록(`OnceLock` 재사용):
  - 기본 태그 + `input`, `section`, `sup`, `details`, `summary`
  - `input`의 `type`, `disabled`, `checked`(선택 속성: 미체크 항목도 유지)
  - `span/div[data-math-style]`(`inline`/`display`), `code[data-meta]`
  - `[data-sourcepos]`, `[title]`, `[align]`, `[class]`(허용 접두사만), `[id]`(헤더 `h-`·각주 `fn-`/`fnref-`), `a[data-footnote-ref|data-footnote-backref]`, `a[href]`(허용 스킴: `http`, `https`, `mailto`, 상대 경로, `#`, `rel="noopener noreferrer"`)
- `javascript:`, `data:`(이미지 포함), 이벤트 핸들러 속성은 어떤 설정에서도 제거한다.
- **Mermaid**:
  - 패치된 버전으로 고정, `securityLevel: 'strict'`
  - 다이어그램 원문은 `textContent`로만 다룸
  - 렌더링 결과 SVG는 DOMPurify(Mermaid 내장)를 거친 것만 DOM에 삽입
  - 앱이 직접 처리하는 다이어그램 유형(ERD 도구)은 첫 줄의 유형 선언을 확인한 뒤에만 도구를 붙임
- 로컬 HTML·SVG 첨부를 링크로 클릭하면 WebView 안에서 열지 않고 `reveal_path`나 시스템 기본 앱으로 넘긴다.
- **탐색 제한**: 최상위 탐색은 실제 앱 진입 origin(번들: macOS `tauri://localhost`, Windows `http://tauri.localhost`; 개발 모드: 설정된 `devUrl`의 스킴·호스트·포트)의 `/` 또는 `/index.html`만 허용한다. 같은 호스트의 다른 자원(`/app.js` 등), 다른 포트, `https://tauri.localhost`, `mdlocal` 등 다른 스킴으로의 탐색은 모두 차단한다. 새 창(`window.open`, `target=_blank`)과 iframe은 모두 차단한다. 링크 클릭은 JS가 가로채서 처리한다(§6.4).

### 2.7 문서 상태 모델

편집 여부, 파일 존재 여부, 충돌, 저장 진행 중, 읽기 전용 사유는 서로 독립적으로 발생하므로 단일 열거형이 아니라 **독립 상태 필드**로 기록한다.

```
DocSession (Rust, Inner.docs[docId]의 값) {
  path, info(세션 저장 형식: encoding, bom, eol, trailingNewline, readOnly)
  disk_info             // 마지막으로 확인한 디스크 파일의 실제 형식 (keepMine 형식 차이 판별용)
  disk_hash             // 마지막으로 확인한 디스크 바이트 해시
  text: Arc<str>        // 마지막으로 확인한 디스크 LF 정규화 텍스트 (Timeline과 공유)
  gate, saves           // 문서별 직렬 잠금과 저장 대기열 (SaveQueue)
  saved_rev, edited_rev // 저장·편집 순번 (dirty = edited_rev > saved_rev)
  version               // 디스크 상태가 바뀔 때마다 1씩 증가하는 Rust 단조 순번
  save_gen              // 실제 디스크 교체 세대 (연속 저장 baseHash 연결)
  last_change_by_self   // 직전 디스크 변경이 앱 저장이었는지
  missing: bool         // 파일 삭제·이름 변경 감지 여부 (재생성 시 false로 해제)
  must_write: bool      // keepMine 등 형식·내용 차이로 무편집 생략을 금지해야 하는지
  allow_remote: bool    // 현재 문서 세션의 원격 이미지 허용 여부
  editing: bool         // 편집 모드 여부 (읽기 모드 체크박스 가드)
  timeline, writing     // 문서별 변경 기록과 작성 중 추적기
}
```

**순서 판정 카운터**
| 카운터 | 소유 | 증가 시점 | 역할 |
|---|---|---|---|
| `openSeq` | JS | 문서·폴더 열기 시작 | 늦게 도착한 이전 문서 열기 응답 폐기 |
| `rev` | JS (`editedRev`/`savedRev` 동기화) | 편집기 내용 변경 | 늦은 `render_preview`/`Saved` 판별, `rev == savedRev`일 때만 `●` 해제 |
| `version` | Rust (`DocSession`) | 외부 변경·저장·충돌 해결 | 늦게 도착한 `doc://external-change`/`doc://conflict`/`Saved`로 최신 디스크 상태가 덮이지 않게 보호 |
| `saveGen` | Rust (`DocSession`) | 실제 파일 교체 성공 | 자기 저장 식별(§6.2)과 연속 저장의 `baseHash` 연결 |
| `root_gen` | Rust (`AppState`) | 워크스페이스 루트 전환 | 지연된 트리 스캔·감시자 설치 스레드가 새 루트를 되돌리지 않게 차단 |

| 사건 | 처리 |
|---|---|
| 편집 | JS `rev += 1`, `rev > savedRev`이면 `●` 표시 |
| `Saved{docId, rev, version}` 수신 | 일치하는 열린 탭의 `savedRev = max(savedRev, rev)`. **현재 rev가 savedRev와 같을 때만** `●`를 지움 |
| 저장 중 추가 편집 | `●` 유지. 저장이 끝나면 다음 저장이 가능 |
| 외부 변경 (Clean) | `missing = false`, 디스크 형식 채택(`AdoptDisk`), DOM 교체 + 스크롤 앵커 |
| 외부 변경 (Dirty/Saving) | `missing = false`, 편집본 저장 형식 유지(`KeepSession`), 덮어쓰지 않고 `conflict` 표시 → 선택지 (§6.1.3) |
| 파일 삭제 → 재생성 (`Dirty` 포함) | 삭제 시 `missing = true` 배너. 재생성 시 `missing = false`로 즉시 해제(`Dirty`면 `conflict` 분기에서도 `missing` 해제 및 배너 갱신) |
| 탭 닫기 / 루트 전환 / 창 닫기 | `Dirty`·`conflict` 탭마다 저장 / 저장 안 함 / 취소. 일반 탭 전환에서는 편집본을 유지 |

---

## 3. 레이아웃과 모드

### 3.1 3단 레이아웃
```
┌──────────┬──────────────────────────────┬─────────┐
│ 사이드바  │ 본문 뷰어 / 분할 에디터          │ 미니맵   │
│ (트리)    │                              │ / 목차   │
└──────────┴──────────────────────────────┴─────────┘
   Cmd+\                  Cmd+E               Cmd+Shift+\
```
- 좌측 트리와 우측 미니맵(기본 128px, 80~160px)의 너비는 드래그·방향키로 조절한다. 좌측 트리는 상단 미리보기·편집 버튼 묶음의 오른쪽 끝과 도구 모음 여백까지 확보하며, 버튼 묶음이 숨겨지면 상단 탐색 버튼을 기준으로 한다. 최소 160px과 최대 340px을 적용한다. 저장된 너비가 최대치를 넘으면 최대치로 표시한다. 단일 화면에서는 읽기 폭 480px와 양쪽 본문 여백·내부 여유 12px를, 분할 화면에서는 원문과 미리보기에 합계 780px를 우선 남기고, 미니맵의 최소 너비를 확보할 수 없으면 접는다. 화면에 적용되는 너비 제한은 저장된 선호 너비를 바꾸지 않는다.
- 두 패널 경계의 조작 영역은 10px이다. 마우스를 올리거나 드래그할 때는 가는 중립색 선으로 경계를 표시하고, 키보드로 포커스하면 선을 조금 더 굵게 표시한다. 드래그 중에는 좌우 조절 커서를 유지한다.
- 프로토타입의 파일 트리와 미니맵 경계도 같은 10px 조작 영역을 쓰며, 호버·드래그는 1px, 키보드 포커스는 2px 중립색 선으로 표시한다.
- 앱과 프로토타입은 읽기 영역에 480px, 본문 좌우 여백, 내부 여유 12px을 우선 배정하고 남은 폭에서 파일 트리와 미니맵의 표시 여부를 결정한다. 파일 트리에 최소 160px을 배정할 수 없으면 트리를 접고, 트리 토글로 본문 위에 잠시 연다. 바깥 클릭이나 Esc로 오버레이를 닫는다.
- 문서 메뉴와 트리 메뉴를 열면 첫 활성 항목에 포커스한다. 문서 메뉴 버튼에서 ↑로 열면 마지막 항목에 포커스한다. ↑/↓·Home/End로 활성 항목 사이를 이동한다. Esc와 항목 실행 때 호출 위치로 복귀하고, Tab은 메뉴를 닫고 다음 또는 이전 컨트롤로 이동한다. 트리 메뉴는 컨텍스트 메뉴 키와 Shift+F10으로도 연다.
- CSS grid는 영역 이름(`grid-template-areas`)으로 배치를 고정한다. 패널을 숨길 때 남은 요소가 엉뚱한 열로 자동 배치되는 문제를 막기 위해서다(ERD 프로토타입에서 확인).
- **창 상단**: Windows는 앱 메뉴·탐색 버튼, 미리보기·Markdown 편집, 열린 문서 탭 바(`#tabZone`), 최소화·최대화/복원·닫기를 한 행(`44px`)에 배치한다. macOS는 오버레이 타이틀바(`TitleBarStyle::Overlay`, `hidden_title(true)`)를 사용해 시스템 창 제어(닫기·최소화·전체화면) 바로 옆에 앱 메뉴·탐색 버튼, 미리보기·Markdown 편집, 열린 문서 탭 바를 같은 행(`44px`)으로 배치하고, 시스템 창 제어 버튼을 상단 행의 세로 중앙에 맞춰 배치한다. 전체화면에서는 좌측 창 제어 여백을 자동으로 제거한다. 두 OS 모두 상단 빈 영역으로 창을 이동하고 닫기 경로는 열린 탭의 미저장 확인을 거친다. macOS 시스템 메뉴 바와 열기·저장·인쇄·검색·보기 단축키는 기존 실행 경로에 연결한다.
- **스크롤 격리**: 화면 루트(`html`, `body`, `.app`)의 스크롤과 탄성 바운스(`overscroll-behavior: none`)를 막아 본문·좌측 트리·우측 패널·편집기 스크롤 시 상단 툴바와 하단 상태 바가 함께 끌려 움직이지 않게 한다. 인쇄 시에는 문서 전체가 출력되도록 루트 오버플로를 복원한다.
- **첫 화면**: Windows 창은 숨긴 상태에서 만들고 네이티브 메뉴를 숨긴 뒤 웹뷰가 준비 표시를 구성할 때 노출한다. 초기화·세션 복원·첫 문서 또는 폴더 열기 중에는 본문 영역 상단에 2px 로딩 바를 두고, 본문 안에는 현재 단계 안내를 가운데에 표시한다. 진행률 수치 없이 강조선이 왼쪽에서 오른쪽으로 흐르며, 시스템이 모션 감소를 요청하면 강조선을 고정한다. 완료되면 즉시 문서 또는 빈 화면으로 전환하고, 실패하면 기존 열기 오류나 시작 오류를 표시한다.

### 3.2 좌측 문서 트리
- 파일 트리의 세로 스크롤바 너비는 6px로 둔다.
- 루트: CLI·대화상자·드롭으로 지정한 폴더. 없으면 문서의 상위 폴더.
- 트리 상단의 폴더 이름과 화살표는 현재 활성 폴더의 메뉴 버튼이다. **폴더 열기**는 활성 폴더가 있는 경우에도 같은 이름으로 표시하며, 폴더 선택 창을 연다. **최근 작업 폴더**는 기록에서 폴더를 골라 전환한다. 이미 활성인 폴더는 최근 메뉴에서 제외한다. 폴더 전환은 기존 미저장 확인을 거친다. **숨김 폴더 표시/숨기기** 설정도 이 메뉴에서 바꾼다.
- 최근 작업 폴더 이름 옆의 **×** 버튼으로 기록을 하나씩 제거한다. 제거하면 메뉴는 열린 상태로 유지하며 키보드 포커스는 다음 폴더, 이전 폴더, 숨김 폴더 설정 순으로 이동한다.
- 표시 대상: `.md`/`.markdown` 파일과 이를 포함한 폴더. `▸`/`▾`로 접고 펼치며, 두 상태에 맞는 폴더 아이콘을 표시한다. 폴더 아이콘은 강조색 윤곽으로 그리고 이름을 굵게 표시한다. 접힌 폴더만 아이콘 안을 같은 색 35% 농도로 채워 펼친 폴더와 구분한다. 파일 아이콘은 보조 글자색 윤곽만 그리고 이름은 보통 굵기로 표시해, 아이콘 색과 채움만으로 폴더와 파일을 구분할 수 있게 한다. 현재 문서를 강조하고 상위 폴더를 자동으로 펼친다.
- 프로토타입은 파일 트리 너비가 215px 이하이면 파일명의 확장자 표기를 숨기고 말줄임으로 긴 이름을 처리한다. 툴팁에는 전체 상대 경로를 표시한다.
- 작업 폴더 선택 아래에 **새로 만들기**와 **검색**(`Cmd/Ctrl+K`) 버튼을 한 행씩 배치한다. 파일 트리의 로딩·빈 목록 안내는 트리 왼쪽 기준선에 맞춘다.
- 앱과 프로토타입(`/preview`)은 작업 폴더를 열어 첫 트리를 기다리는 동안 트리와 본문 영역 상단에 각각 2px 로딩 바를 표시한다. 트리에는 `문서 목록을 불러오는 중…` 안내를 표시하고, 열린 문서가 없으면 본문 중앙에 같은 안내와 Glide 앱 아이콘의 날다람쥐(§9.1)를 투명 배경으로 표시한다. 날다람쥐가 제자리에서 살짝 떠올랐다가 내려오는 동안, 얼굴 앞 오른쪽에서 불어온 바람결이 캐릭터 뒤로 지나가는 모션을 한 번 재생한다. 첫 목록 또는 빈 목록이 표시되면 로딩을 끝내고, 문서가 열려 있지 않은 본문에는 §8.2의 폴더 상태별 안내를 표시한다. 앱은 트리 준비 이벤트에 맞춰 로딩을 끝낸다. 진행률 수치는 표시하지 않고, 모션 감소 설정에서는 강조선과 날다람쥐를 고정하고 바람결을 숨긴다.
- 제외 규칙·숨김 폴더 정책: `.gitignore` + 기본 목록(`node_modules`, `.git`, `target`, `dist`, `build`, `.venv`, `__pycache__`, `.idea`, `.vscode`). 최대 깊이 8, 최대 항목 20,000개(넘으면 경고 배너). 숨김 폴더는 기본 숨기되 `.claude`·`.github`·`.cursor`는 기본 표시하고, "숨김 폴더 표시" 토글(`Cmd/Ctrl+Shift+.`)을 둔다. `.git/`은 어떤 설정에서도 항상 제외한다.

| 대상 경로 | 트리 표시 | 전체 검색(P07) | 열린 문서 감시(§6.2) |
|---|---|---|---|
| `.git/` 내부 | 항상 제외 | 항상 제외 | 항상 제외 |
| `.gitignore`에 일치하는 경로(`.github` 등 포함) | 제외 (`.gitignore` 우선) | 제외 (`.gitignore` 우선) | **감시함** (열린 문서 일치 최우선) |
| `.claude`·`.github`·`.cursor` (`.gitignore` 미일치) | 기본 표시 | 기본 포함 | **감시함** |
| 그 밖의 숨김 폴더(`.secret` 등, `.gitignore` 미일치) | 토글 켜면 표시 | 토글 켜면 포함 | **감시함** |

- 트리에서 파일을 선택하면 새 탭을 열고 이미 열린 파일이면 해당 탭으로 전환한다(§14.5).
- 파일 시스템이 바뀌면 트리를 500ms 디바운스로 갱신한다.
- frontmatter `status` 배지를 표시한다. 컨텍스트 메뉴에 OS별 파일 관리자 이름(macOS “Finder에서 보기”, Windows “파일 탐색기에서 보기”), **절대 경로 복사**, 새 문서 생성을 제공한다. 절대 경로는 파일과 폴더 모두 텍스트로 복사한다. 트리의 Markdown 파일 행에 포커스를 두고 `Ctrl+C`(macOS `Cmd+C`)를 누르거나 **파일 복사**를 선택하면 파일 항목을 OS 클립보드에 담아 탐색기 또는 Finder에서 붙여넣을 수 있다. 본문과 편집기에서 선택한 텍스트의 복사에는 기존 단축키를 사용한다. 새 문서 이름은 앱의 입력 대화상자에서 받고 Enter로 확정, Esc로 취소한다. 확장자 생략 안내는 파일 이름 입력란 아래에 표시한다. 기존 파일명 검증을 거쳐 문서를 만든 뒤 탭에서 연다.
- 새 문서 대화상자는 생성 위치를 표시하고, 확장자를 자동으로 붙이는 경우 사용할 파일 이름을 입력란 아래에 보여 준다. 생성 중 중복 제출을 막고, 실패하면 입력을 유지한 채 대화상자에 이유를 표시한다.

### 3.3 모드 전환 (`Cmd/Ctrl+E`)

**뷰어 모드**
- 렌더링된 본문 오른쪽에 목차 눈금과 미니맵을 배치한다. 미니맵이 보일 때는 본문 스크롤바를 숨긴다. 미니맵이 접혀 있고 우측 목차가 표시되면 목차 눈금을 본문 영역 오른쪽 상단에 고정하고 그 오른쪽에 본문 스크롤바를 표시한다. 문서 정보의 펼침 상태와 본문 스크롤 위치는 목차 눈금 위치에 영향을 주지 않는다. 관련 링크는 **앱 메뉴 → 이동 → 관련 링크**에서 연다.
- 문서 변경 기록은 앱 메뉴의 보기에서 연다(§14.1).
- **미니맵**: 실제 본문의 줄·블록 위치를 축소한 선과 윤곽을 표시해 스크롤바처럼 조작할 수 있다.
  - 캔버스에는 본문의 줄과 블록 위치만 투영하며 문서의 식별자·링크·조작 요소를 복제하지 않는다.
  - 미니맵 그림과 조작 영역은 `aria-hidden="true"`·`inert`(포커스 불가)로 두어 스크린 리더에서 숨기고(본문 스크롤로 대체) 키보드 사용자 동작을 방해하지 않는다.
  - 패널이 접혀 있으면 생성을 건너뛴다.
  - 1MB가 넘는 문서는 블록 윤곽만 그리는 간이 미니맵으로 자동 전환한다.
  - **클릭**: 뷰포트 상자 밖을 누르면 누른 지점이 화면(뷰포트) 가운데에 오도록 본문을 이동한다.
  - **끌기**: 뷰포트 상자(현재 보이는 영역 표시)를 잡고 끌면 `pointer capture`로 연속 이동한다(끄는 동안 텍스트 선택 방지). 상자 밖을 누른 채 끌어도 클릭한 위치부터 연속 이동한다.
  - **휠·트랙패드**: 미니맵 위에서 휠·트랙패드를 굴리면 본문이 같은 감각(관성 스크롤 포함)으로 스크롤된다.
  - **긴 문서**: 미니맵 높이가 패널보다 길면 본문 스크롤 비율에 맞춰 미니맵 내용도 함께 이동해 뷰포트 상자가 항상 패널 안에 보이게 한다(VS Code 미니맵 방식).
  - §5.3 스크롤 앵커 복원, §5.2 새 내용 따라가기(미니맵으로 위로 이동 시 자동 해제), 목차 스파이와 충돌하지 않는다.
  - **노출 여부**: 설정의 화면 카테고리에서 켜고 끈다(기본 표시, 기기별 저장). 미니맵의 왼쪽 18px에 목차 눈금을 배치한다.
  - 축소 페이지는 패널 상단에서 6px 아래에 시작한다. 현재 화면 테두리는 페이지 양옆을 2px씩 감싸며, 눈금은 축소된 제목의 시작 높이에 맞춘다. 클릭과 드래그에도 같은 상단 여백과 배율을 적용한다.
- **목차**: H1~H6이 두 개 이상이면 우측 눈금에서 제목을 탐색한다. 우측 탐색을 놓을 공간이 부족하면 본문 제목·문서 정보 아래에 접힌 목차를 표시한다. 두 위치에서 모두 제목을 선택하면 해당 섹션으로 이동한다. 눈금에 마우스를 올리면 H1~H6 목록을 표시한다. 눈금에 키보드 포커스를 주면 목차 안내가 뜨고 Enter로 목록을 열 수 있다. 목차·앵커 클릭으로 사용자가 이동한 경우에만 도착 제목을 잠깐 강조하고 목차 현재 항목(`aria-current="location"`)을 갱신한다(§5.3).
- 목차 팝업은 제목 목록을 표시하고 긴 제목은 두 줄까지 표시한다. 가로 폭은 제목 글자 길이에 맞춰 가변(`180~380px`, 창이 좁으면 본문 왼쪽 여백까지)으로 조절하고, 항상 우측 목차 눈금(미니맵 왼쪽 경계) 바로 왼쪽에 커서 높이 기준으로 열어 미니맵을 가리지 않으며 본문 영역의 상·하단 안쪽으로 제한한다. 팝업 높이를 넘는 제목은 목록 안에서 스크롤한다.
- 프로토타입은 일반 문서에서 우측 목차를 표시하고, 미니맵이나 우측 목차 눈금이 보이는 동안에는 본문 안 접힌 목차를 숨긴다. 팝업 목록은 H1~H6을 표시하고, 미니맵의 눈금은 H1·H2를 표시한다. 목록이 길면 팝업 내부에서 스크롤하며, 항목을 선택하면 제목으로 이동하고 팝업을 닫는다.
- 앱과 디자인 프로토타입의 **설정 → 화면 → 목차 항상 표시**를 켜면 읽기·분할 미리보기의 본문 오른쪽에 제목 목록을 고정한다. 목록 내부에서 스크롤하고 제목을 선택하면 이동한 뒤에도 목록을 유지한다. 미니맵 설정은 별도로 적용하며, 미니맵을 끄면 본문 스크롤바를 표시한다. 고정 설정은 기본 꺼짐이며 기기에 저장한다. 제목이 두 개 이상이고 본문·패널의 최소 너비를 확보할 때 고정하고, 폭이 부족하면 기존 눈금 또는 본문 목차를 사용한다.
- 고정 목차는 파일 트리와 같은 중립색 바탕을 사용하고, 머리글 아래에 가는 구분선을 둔다. H1·H2는 약간 굵게 하고 앞에 여백을 두어 절을 구분하며, 하위 절은 들여쓰기로 계층을 표시한다. 현재 절의 배경은 파일 트리의 선택 배경과 같은 색을 사용한다. 이 스타일은 고정 목록에서만 사용한다.
- 고정 목차 머리글의 **목차 접기** 버튼을 누르면 **목차 항상 표시**를 끄고 기존 목차 눈금으로 돌아간다. 읽던 위치를 유지하고 포커스를 눈금으로 옮긴다. 눈금에 마우스를 올리거나 클릭 또는 Enter로 제목 목록을 열 수 있다. 고정 목차를 다시 표시하려면 **설정 → 화면 → 목차 항상 표시**를 켠다. 선택한 설정은 앱을 다시 열 때도 적용한다.

**편집 모드**
- 라이브 프리뷰가 켜져 있으면 편집 가능한 문서를 처음 열거나 처음 활성화할 때 CodeMirror 6 **라이브 프리뷰**를 표시한다. 이미 활성화했던 탭은 그 탭의 모드와 스크롤 위치를 복원한다(§14.5). 읽기 전용·UTF-16·파일 없음 상태에서는 읽기 화면을 사용한다. 툴바의 “읽기”와 “편집”으로 라이브 편집과 Rust 렌더링 화면을 오갈 수 있다. 인쇄·내보내기도 Rust 렌더링과 정화(§2.6.4)를 사용한다.
- 편집기 하나가 문서 전체 원문을 가진다. 강조·취소선·인라인 코드·링크·이미지·인라인 수식의 기호는 커서나 선택 범위가 닿은 요소에서만 표시한다. 제목 기호는 해당 제목 줄에서, 인용·목록·체크 상자 기호는 해당 줄에서 기호 끝까지의 범위에 커서나 선택이 닿을 때 표시한다. 장식 전후에 원문의 커서 위치를 유지한다. 저장·실행 취소·미저장 표시·충돌 처리(§6.1)는 원문 편집과 같다.
  - 꾸미는 요소: 제목, 굵게·기울임·취소선, 인라인 코드, 링크(글자만 표시), 인용, 콜아웃(읽기 화면과 같은 종류 이름표), 글머리표, 할 일 체크 상자(누르면 원문의 `[ ]`·`[x]`만 바꾼다), 구분선, frontmatter, 코드 블록.
  - 위젯: 블록 수식·Mermaid는 커서가 블록 밖에 있을 때 그림으로 보이고, 누르면 그 자리에 커서를 두고 원문으로 펼친다. 인라인 수식과 이미지는 선택이 닿지 않은 요소에서 위젯으로 보인다. 선택이 닿은 이미지의 그림은 원문과 함께 유지한다.
  - 표의 셀 위 입력란에서 해당 셀의 원문을 고친다. 셀에 입력한 파이프는 `\|`로 이스케이프하며 다른 원문은 보존한다. Tab·Shift+Tab은 다음·이전 셀, Enter는 아래 행 같은 열, Esc는 표 밖으로 이동한다. 표 도구에서 현재 셀을 기준으로 행·열을 추가하거나 삭제할 수 있다. 머리글 행과 마지막 열은 삭제할 수 없다. 구조 변경 한 번은 실행 취소 한 번으로 되돌린다.
  - 본문 폭·문단과 제목 여백·목록의 매달린 들여쓰기·인용과 콜아웃·코드 블록·표는 읽기 화면 스타일을 따른다. Markdown 블록 사이 빈 원문 줄은 편집할 수 있게 두고 표시 높이를 줄인다.
  - 정화(§2.6.4): 위젯의 문서 글자는 `textContent`로 넣는다. 코드 구문 강조는 읽기 화면과 같은 hljs 등록 언어만 쓰며, 결과 HTML은 화면에 넣지 않고 글자 위치와 class만 장식으로 쓴다. 수식은 KaTeX(`trust: false`), Mermaid는 읽기 화면과 같은 렌더러·캐시(securityLevel strict)와 ID 범위 지정, 이미지는 읽기 화면과 같은 주소 규칙(§2.4: 로컬은 앱 프록시, 원격은 허용 전 차단)을 쓴다.
  - 읽기 화면에서 라이브 프리뷰 편집으로 전환할 때는 상단 **편집** 버튼이나 모드 전환 단축키를 사용한다. 본문 더블클릭은 브라우저의 텍스트 선택 동작에 맡긴다.
  - 블록 위젯은 구문 트리의 블록 수준 노드를 사용하고, 줄과 인라인 장식은 화면에 보이는 범위와 그 주변에서 계산한다.
- **라이브 프리뷰 편집**은 기본으로 꺼져 있다. 앱을 처음 실행해 문서를 열면 읽기 화면으로 시작하고, 편집 시 고정폭 원문 편집과 아래 블록 편집을 쓴다. 설정의 화면 카테고리에서 라이브 프리뷰 편집을 켤 수 있으며, 저장된 선택을 기기별로 적용한다.
- 보기 메뉴에서 원문·미리보기 분할을 선택할 수 있으며, 문서 영역이 좁으면 원문 영역에 전체 폭을 쓴다. 분할 시 우측에 실시간 미리보기(`render_preview`, 입력 후 120ms 디바운스)를 표시한다. 원문 전용 모드에서는 렌더링을 미루고 읽기·분할 전환, 인쇄·내보내기 시 최신 편집본을 반영한다.
- **블록 편집**(라이브 프리뷰를 끈 경우): 읽기 화면 본문에 포커스가 있을 때 F2를 누르면 화면 최상단 블록을 그 자리에서 Markdown 원문으로 편집한다. 본문과 표 셀의 더블클릭은 브라우저의 텍스트 선택 동작에 맡긴다.
- 블록 편집기는 렌더링된 블록과 같은 위치·폭에서 열리고, 나머지 본문은 렌더링 상태로 둔다. 서식 도구 막대를 끼워 넣지 않아 본문이 밀리지 않는다. Markdown 기호는 그대로 표시하며 `⌘B`·`⌘I`(Windows `Ctrl`)로 굵게·기울임을 적용한다.
- 블록의 원문 범위는 렌더링 결과의 `data-sourcepos` 줄 번호로 정한다. 블록 편집기의 입력은 즉시 문서 Markdown 버퍼의 해당 범위에 반영해 미저장 표시·저장·탭 닫기 확인이 원문 편집과 같게 동작한다(§6.1). 블록 편집 중 실행 취소는 그 블록 안에서 처리한다.
- Esc, `⌘Enter`, 블록 밖 클릭, 탭 전환으로 편집을 마친다. 편집을 마치면 최신 원문을 Rust 렌더러와 정화(§2.6.4)를 거쳐 다시 렌더링하고, 편집한 블록 위치를 유지한다. 블록 편집 중 문서 정보 수정·체크박스 전환·외부 변경이 들어오면 먼저 블록 편집을 마친다.
- 이미지 붙여넣기는 원문 편집에서 한다. 블록 편집 중 이미지를 붙여넣으면 안내만 표시한다.
- 라이브 프리뷰를 끈 원문 영역에는 문서 배경과 고정폭 글꼴을 사용한다. 원문 단독 화면은 탭 바로 아래에서 시작하며, 분할 화면에서는 원문과 줄 번호를 얇은 선으로 구분한다. 두 모드에서 편집기 포커스가 있을 때 현재 줄을 옅게 표시한다.
- 프로토타입 원문 편집기는 포커스가 있을 때 커서가 위치한 줄의 배경과 왼쪽 짧은 선을 표시한다.
- 앱과 프로토타입은 문서 작업 영역이 780px 이상일 때 분할 편집을 열 수 있다. 원문과 미리보기 사이의 경계를 드래그하거나 좌우 방향키로 원문 비율을 30~70%에서 조절한다. 앱의 가운데 경계는 경계선을 중심으로 6px 폭에서 드래그를 받는다. 마우스를 올리거나 드래그하면 파일 트리 경계와 같은 1px 선으로 표시한다. 기본값은 50%이며, 앱은 마지막 비율을 기기별로 저장한다. 창을 줄이면 원문만 표시하고, 작업 폭이 다시 넓어지면 선택한 분할 비율로 돌아온다. 설정에서 패널 너비를 복원하면 분할 비율도 50%로 돌아간다.
- 원문 단독 화면은 편집기 줄과 줄바꿈을 캔버스에 축소해 표시한다. 우측 패널의 표시 설정·너비와 클릭·드래그·휠 조작은 뷰어와 공유하며, 조작 시 원문을 스크롤한다. 분할 화면은 미리보기의 미니맵을 표시한다.
- 탭별 읽기·편집 모드와 편집 상태를 유지한다(§14.5).
- 스크롤 동기화: 편집기 상단 줄 ↔ `data-sourcepos` 블록. on/off 토글.
- 미리보기 블록을 더블클릭하면 해당 줄로 이동한다.

### 3.4 검색
- `Cmd/Ctrl+F`: 본문 또는 편집기 우측 상단(미니맵·목차 눈금 왼쪽 여백 안쪽)에 콤팩트 플로팅 카드로 문서 내 찾기를 연다. 본문 레이아웃을 아래로 밀지 않으며, 편집기에 포커스가 있거나 원문만 표시 중이면 원문을 검색한다.
- 한글 조합이 끝나면 별도의 입력 이벤트가 없어도 확정된 검색어 전체로 결과를 갱신한다.
- 플로팅 찾기 카드 왼쪽의 펼침 화살표(`▸`)나 **`Cmd+Option+F` / `Ctrl+H`** 로 **바꾸기** 행을 열고 닫을 수 있다. 대소문자 구분·단어 전체 일치·정규식 옵션을 그대로 적용해 **바꾸기(`Enter`)**와 **모두 바꾸기(`Cmd/Ctrl+Enter`)**를 실행하며, 편집 기록(Undo)과 미저장 상태를 유지한다. 읽기 전용·파일 없음 문서에서는 바꾸기 버튼을 비활성화한다.
- 한 줄 찾기에 **대소문자 구분**, **단어 전체 일치**, **정규식 검색**을 제공한다. 앱 시작 시 모두 꺼져 있으며, 버튼을 눌러 현재 검색어에 적용한다. 단어 경계는 인접한 유니코드 문자·결합 표시·숫자·밑줄을 기준으로 판정한다. 정규식은 별도 작업에서 실행하고, 오류나 시간 초과를 찾기 바에 알린다. 길이가 0인 결과는 제외하며 정규식 결과가 10,000개를 넘으면 안내를 표시한다.
- 좌측 트리의 **검색** 버튼(`Cmd/Ctrl+K` 또는 `Cmd/Ctrl+Shift+F`)에서 작업 폴더와 하위 폴더를 검색한다. 대소문자를 구분하지 않고 파일명 부분 일치를 먼저 표시한 뒤 본문 일치를 이어 붙인다. 문서는 한 번만 표시하고, 본문 결과에는 첫 일치 문구를 보여 준다. 검색어가 비면 최근 문서를 표시한다. 문서 내 찾기와 검색어는 각각 유지한다.
- 프로토타입 검색 결과는 파일명과 발췌에 일치한 구절을 강조한다. 발췌는 읽을 수 있는 문구를 우선 사용하고, 링크 주소가 일치한 경우 주소도 보여 준다.
- 프로토타입 팝업은 현재 작업 폴더와 결과 수를 표시한다. 입력 전에는 최근 문서와 그 밖의 폴더 문서를 보여 준다. 입력하면 파일명, 본문, 상대 경로만 일치한 결과 순으로 표시한다. 결과를 선택하면 문서로 이동하고 팝업을 닫는다.
- 검색 팝업은 화면 중앙 상단(`20vh`)에 모달로 표시하며, 결과에 파일 아이콘·이름·상위 경로와 본문 발췌를 표시한다. 검색 팝업은 팝업 바깥을 누르거나 Esc를 누르면 닫힌다. 바깥을 눌러 닫을 때는 누른 위치의 기본 동작을 허용한다.
- 본문 검색은 Rust 역색인과 기존 트리 제외 규칙을 사용하며 결과를 스트리밍하고 취소할 수 있다. 본문이 2MB를 넘거나 색인 한도로 제외된 파일은 파일명으로 찾을 수 있다. 색인 한도에 도달하면 전체 검색·백링크·깨진 링크 검사에 일부 문서만 반영됐다고 표시한다. 입력에 포커스를 유지하면서 ↑/↓로 고르고 Enter로 연다. 결과가 아직 없으면 Enter로 검색을 실행한다.

---

## 4. 기술서 특화 렌더링

### 4.1 comrak 설정 (1.2.0)

| 필드 | 값 | 비고 |
|---|---|---|
| `extension.table`, `tasklist`, `strikethrough`, `autolink`, `footnotes` | `true` | |
| `extension.alerts` | `true` | 출력 클래스는 골든 테스트에서 검증 |
| `extension.math_dollars` | `true` | |
| `extension.front_matter_delimiter` | `Some("---")` | |
| `extension.header_id_prefix` | `Some("h-")` | 문서 내용의 id와 앱 UI의 id 충돌 방지 |
| `extension.header_id_prefix_in_href` | `true` | 문서 내부 앵커 링크에도 같은 접두사(`#h-`) 부여 |
| `render.sourcepos` | `true` | |
| `render.full_info_string` | `true` | 코드 펜스 `title="…"`을 `code[data-meta]`로 보존 (§4.5) |
| `render.r#unsafe` | `false` | |

필드 이름과 타입은 고정한 버전의 문서를 기준으로 컴파일 테스트로 확인한다. 위 표는 1.x 문서 기준이다.

### 4.2 Frontmatter
- YAML은 크기 64KB, 중첩 깊이 16, 항목 수 500까지만 받으며, 파싱 전 YAML 앵커·별칭(`&`, `*`)을 거부한다(`frontmatter.rs`). 넘으면 원문 표시로 폴백한다.
- 속성은 본문 제목 위 **문서 정보**의 키-값 목록으로 기본 펼침 표시한다. 배열은 칩으로, 날짜는 원문 그대로, `status`는 상태 칩으로 표시한다. 본문에 H1이 없으면 기존처럼 `title`을 대표 H1으로 표시한다.
- 편집 가능한 문서에서는 기존 최상위 단일 행 값과 단순 배열 항목을 클릭해 그 자리에서 수정한다. Enter나 포커스 이동으로 반영하고 Esc로 취소한다. 대상 값의 원문 범위만 바꾸며 주석·키 순서·다른 값을 보존한다. 복합 값은 원문에서 편집한다. 블록 편집은 본문 블록 범위만 바꾸므로 YAML을 덮어쓰지 않는다.
- 파싱에 실패하면 문서 정보를 펼친 상태로 원문 YAML 코드 블록과 경고 배지를 보여 주고, **본문 렌더링은 계속한다.**

### 4.3 수식
- `data-math-style` 요소에 KaTeX `render()`를 호출하고, `throwOnError: false`, `trust: false`로 둔다. `auto-render`는 쓰지 않는다.
- 정상 렌더링 상태에서는 원문을 숨기고 사용자가 요청(더블클릭)할 때만 원문 보기를 전환한다(§5.2 작성 중 마지막 블록 유예는 예외).

### 4.4 Mermaid
- `/preview`의 `docs/diagrams.md`는 결제 데이터를 예시로 ERD, 승인 플로우차트, 시퀀스 다이어그램을 한 문서에서 보여 준다.
- 라이트·다크 테마를 따라간다. 테마가 바뀌면 `data-src`에 보관한 원문으로 다시 그린다.
- `svg-pan-zoom`으로 드래그 이동·리셋을 제공하고, **휠 확대·축소는 `Ctrl/Cmd+휠`일 때만** 동작한다(일반 휠은 페이지 스크롤로 통과). 적용하기 전에 원본 SVG와 `viewBox`를 보관한다(viewBox가 없으면 `getBBox()`로 계산).
- 도구: 전체화면 모달, **원본 SVG 기준 SVG/PNG 저장**(줌 상태와 무관), PNG 클립보드 복사, 원문 보기(정상 렌더링 상태에서는 요청 시에만 표시; 오류 폴백 §5.1·작성 중 마지막 블록 §5.2는 예외).
- 인쇄 전(`beforeprint`)에 줌·팬을 리셋한다.
- 플로차트의 노드·경로 탐색, 구조 점검, 방향 전환, 원문 이동은 §14.4를 따른다.

### 4.5 코드 블록
- 구문 강조, 줄 번호(자체 구현), 복사, 30줄 넘으면 접기.
- 언어 라벨과 파일명(코드 펜스 info 문자열의 `title="…"`, AST에서 읽음)을 표시한다. ` ```diff `는 추가/삭제 줄에 배경색을 넣는다.
- 읽기 모드에서 펜스로 표기된 코드 블록의 언어 라벨을 누르면 `text`와 내장 구문 강조 언어 중 하나를 선택해 저장할 수 있다. 언어 태그가 비어 있으면 라벨은 `text`다. 저장이 끝나면 라벨과 구문 강조를 갱신하고 읽던 위치를 유지한다.
- `set_code_language`는 저장된 읽기 문서에서만 허용한다. 문서 gate 안에서 문서 상태와 `baseHash`를 확인하고, `sourcepos`의 시작 줄·열에 실제 코드 펜스가 있는지 AST로 확인한다. 여는 펜스의 첫 언어 토큰을 교체하거나 없으면 추가한다. 코드 내용, 펜스 기호, 파일명 메타데이터, 인코딩·BOM·개행을 포함한 나머지 바이트는 유지한다. 외부 변경과 충돌하면 디스크의 내용을 유지한다. 저장 성공 시 변경 기록에 내 저장으로 남긴다.
- 디자인 프리뷰(`/preview`)와 앱 프리뷰(`/app-preview?sample=cases`)는 `text`에서 `Java`로 바꾸는 예제를 제공한다. 디자인 프리뷰는 브라우저에 샘플 원문을 저장하고, 앱 프리뷰는 모의 문서 세션에 저장한다.
- 앱과 디자인 프리뷰에서는 언어 라벨에 붙은 선택 목록을 열고 항목을 고르는 즉시 저장한다. 현재 언어를 표시하며, 방향키로 이동하고 Enter로 선택할 수 있다. Esc와 바깥 클릭으로 목록을 닫는다.

### 4.6 표
- 가로 스크롤 컨테이너(`.table-scroll`)에 넣고, 호버·포커스 시 표 테두리 바깥 위쪽 우측에 슬림 플로팅 바로 "TSV 복사"와 "Markdown 복사"를 제공해 표 헤더를 가리지 않는다.
- 화면의 표는 내용에 맞춰 너비를 잡고, 각 셀의 내용 영역을 4.5em 이상으로 유지한다. 긴 내용은 셀 안에서 줄바꿈하고, 좁은 본문이나 표에서는 기본 열 너비를 유지한 채 표 안에서 가로로 스크롤한다.
- 읽기·분할 미리보기·라이브 프리뷰에서 표 오른쪽 손잡이를 끌어 표 전체의 표시 너비를 조절한다. 손잡이에 포커스를 둔 채 좌우 방향키로 너비를 바꾸고, 더블클릭이나 Home으로 자동 너비를 복원한다. 표시 너비는 본문을 넘지 않으며, 창을 다시 넓히면 기억한 너비로 돌아온다.
- 너비는 문서와 머리글별로 현재 기기에 저장한다. 머리글이 같은 표는 문서 안의 순서로 구분한다. 인쇄와 HTML 내보내기는 자동 너비를 사용한다.
- 디자인 프로토타입(`/preview`)의 읽기·분할 화면과 앱 미리보기(`/app-preview`)에서도 같은 손잡이와 가로 스크롤을 사용한다. 미리보기의 너비는 각 화면에서 브라우저에 저장한다.
- 설명과 긴 URL이 있는 셀의 최대 너비는 300px로 두고, 인라인 코드는 셀에 들어갈 때 한 줄을 유지한다. 셀보다 긴 코드는 셀 안에서 줄바꿈한다. 라이브 프리뷰의 편집 표도 같은 규칙을 적용한다.

### 4.7 ERD 뷰어

Mermaid 기능의 확장으로 구현한다. UI는 `prototypes/erd-viewer.html`로 검증했다.

**입력과 모델 생성 주체**

| 형식 | 모델 생성 주체 | 처리 | 단계 |
|---|---|---|---|
| ` ```mermaid ` 블록 중 첫 줄이 `erDiagram`인 것 | JS 표시 전용 파서(`erd.js`) | 렌더링 + ERD 도구. 원본 관계에 FK 열 대응 정보가 없으면 `childCols`/`parentCols`는 빈 배열로 두고 상세 패널에 "열 정보 미지정" 또는 관계 레이블로 표시 | P06 |
| ` ```sql ` 블록 중 `CREATE TABLE`이 있는 것 | Rust `ddl_to_erd` (`erd.rs`, `sqlparser`) | "ERD로 보기" 토글 → Rust가 ERD 모델과 `erDiagram` 원문을 함께 생성 | P06 |

**`dialect?` 생략 시 자동 추정과 부분 실패 보존**
- SQL 입력 크기는 최대 2MB로 제한한다(`TooLarge`).
- `dialect`가 없거나 `"auto"`이면 구문 힌트(백틱·`AUTO_INCREMENT`·`ENGINE=` → MySQL, `AUTOINCREMENT`·`WITHOUT ROWID`·`STRICT` → SQLite, `SERIAL`·`TIMESTAMPTZ`·`JSONB`·`::` → PostgreSQL)를 먼저 보고, 없으면 `PostgreSQL → MySQL → SQLite` 순으로 전체 파싱에 성공하는 첫 방언을 택한다(성공한 파싱 결과를 재사용). 전체 파싱에 실패하면 선택된 방언(힌트가 없으면 PostgreSQL)으로 문장별(`;`) 폴백 파싱을 수행해 정상 `CREATE TABLE`은 보존하고 실패·미지원 문장은 `Unsupported`에 기록한다.

**ERD 모델 (SQL 입력은 Rust 소유, Mermaid 원문과 상세 패널을 모두 이 모델에서 만든다)**
```
Table   { id, schema?, name(원문 식별자), displayName, quoted, columns[], pk: [col], uniques: [[col]] }
Column  { name, type(sqlparser 정규화 타입, 예: NUMERIC(12,2)), nullable, comment? }
Relation{ id, child, childCols: [col], parent, parentCols: [col], name?, parentCard, childCard, identifying, cardinality }
Unsupported { span, reason }   // 해석하지 못한 구문은 버리지 않고 표시
```
- 식별자는 따옴표·대소문자·스키마를 **원문 그대로 보존**한다. Mermaid 엔티티 이름이 필요할 때만 충돌 없는 안전한 별칭(`T1`, `T2`, …)을 만들고 표시 이름은 Mermaid 별칭 문법으로 붙인다. 한글 이름도 보존된다.
- SQL 속성 타입은 `sqlparser`의 정규화 결과(`NUMERIC(12,2)` 등)를 유지하며, Mermaid 출력에서도 문법 안전 형태로 출력한다.
- 복합 FK는 **관계 하나**로 유지한다(열별로 쪼개지 않음). 복합 UNIQUE는 열 집합 단위로 다룬다.
- 지원 방언은 P06에서 PostgreSQL, MySQL, SQLite부터 시작한다. 미지원 구문은 `Unsupported` 목록으로 상세 패널에 표시한다.

**카디널리티·관계선 규칙 (부모 필수성·자식 유일성·식별 관계를 독립 판정)**

| 항목 | 의미 | 규칙 |
|---|---|---|
| 부모 쪽 필수성 | 자식 1건이 참조하는 부모 수 | FK 열이 모두 NOT NULL이면 `\|\|`(정확히 1), 아니면 `\|o`(0..1). PostgreSQL·MySQL은 PK가 암묵적 NOT NULL. **SQLite**는 일반 테이블에서 단일 `INTEGER PRIMARY KEY`(rowid 별칭) 또는 명시적 `NOT NULL`일 때만 NOT NULL이며, `WITHOUT ROWID`·`STRICT` 테이블의 PK는 NOT NULL |
| 자식 쪽 유일성 | 부모 1건당 자식 수 | PK 또는 UNIQUE 열 집합이 **FK 열 집합의 부분집합(`U ⊆ FK`)**이면 `o\|`(0..1, 복합 FK의 진부분집합 유일 키 포함), 아니면 `o{`(0..N). **최소값은 별도 제약이 없으면 항상 0** |
| 관계선 (식별/비식별) | 자식 PK에 FK 포함 여부 | 자식 PK가 비어 있지 않고 **FK 열 전체가 자식 PK의 부분집합(`FK ⊆ child.PK`)**이면 식별 관계 **실선 `--`**, 아니면 비식별 관계 **점선 `..`** |

예:
- 일반 NOT NULL FK `orders(id PK, user_id NOT NULL REFERENCES users(id))` → `users \|\|..o{ orders` (비식별 점선).
- 자식 PK를 구성하는 FK `profiles(user_id PK REFERENCES users(id))` → `users \|\|--o\| profiles` (식별 실선, SQLite 일반 테이블 `INT PRIMARY KEY`는 `\|o--o\|`, `STRICT`·`WITHOUT ROWID`·`INTEGER PRIMARY KEY`는 `\|\|--o\|`).

**도구**
- 테이블·컬럼 검색, 테이블 이동, 연관 강조, 컬럼 상세(PK/FK/UK 배지, 설명, 관계), 화면 맞춤, 저장, 변환 결과(`erDiagram`) 복사.
- **연관 강조 매핑**: 모델의 엔티티 ID와 SVG 요소를 대응시키는 코드는 `diagram.js` 안의 **Mermaid 버전별 어댑터**에 격리한다. 대응이 모호하면(같은 이름이 여러 개, 선 끝점 판정이 애매함) **강조 기능만 끄고** 그림은 그대로 둔다.
- 오류가 나면 모델, 선택, 목록, 상세를 모두 초기화한다.

**범위 밖**: GUI 편집과 드래그 배치, DB 접속, DBML·PlantUML.

---

## 5. AI 생성 문서 특화

### 5.1 Mermaid 오류 폴백
- 다이어그램마다 오류를 격리한다. 오류 메시지·위치·원문을 보여 주고, "오류 복사"는 원문과 오류를 한 번에 복사한다.
- 작성 중(§5.2)에는 오류를 표시하지 않고, 파일이 1초 동안 그대로이면 확정한다.

### 5.2 작성 중 처리 (스트리밍)
- 감시 이벤트에는 250ms 디바운스를 적용한다. 문서별로 3초 안에 2회를 넘는 변경이 있으면 `doc://writing active=true`, 2초 동안 변경이 없으면 false.
- **작성 중에는**:
  - 마지막 블록(파일 끝을 포함하는 블록)의 Mermaid·KaTeX 처리를 미루고 원문 코드로 보여 준다. "작성 중" 배지를 붙인다.
  - 다이어그램 캐시를 활용해 바뀐 블록만 다시 그린다.
- **새 내용 따라가기**(구 명칭 "꼬리 추적"): 켜면 새 내용이 추가될 때 끝으로 스크롤한다. 사용자가 위로 스크롤하면 자동으로 꺼진다.

### 5.3 스크롤 앵커 (리로드 후 보던 위치 유지)
1. 리로드 직전에 JS가 앵커를 기록한다: 화면 최상단 블록의 `sourcepos` 시작 줄 `L_old`와, 그 블록 안에서의 오프셋 비율 `r`(0~1).
2. Rust가 `similar`로 이전 원문 → 새 원문의 줄 대응표(`lineMap`)를 만들어 이벤트에 넣는다.
3. JS는 `L_new = lineMap(L_old)`를 시작 줄로 가진 블록을 찾아 비율 `r`만큼 내려간 위치로 스크롤한다.
4. 해당 블록이 삭제됐으면 가장 가까운 다음 블록, 없으면 이전 블록으로 간다.
   리로드 직전에 문서 맨 위(스크롤 0)였으면 문서 정보가 보이도록 맨 위를 유지한다.
5. 스크롤 복원이 끝날 때까지 미니맵·목차 갱신을 미룬다(레이아웃 점프 방지). Mermaid·이미지 로드로 높이가 바뀌면 앵커 블록 기준으로 한 번 더 보정한다.

### 5.4 섹션 복사·앵커·접기
- H1~H3에 마우스를 올리면 접기/펼치기와 섹션 원문 복사가 테두리 없는 아이콘 버튼으로 나타난다(글자 버튼 금지). 앵커 링크 형식은 `/<워크스페이스_상대경로>#h-slug`(공백 등은 퍼센트 인코딩)이다. 선행 `/` 형식 덕분에 하위 폴더 문서에 붙여 넣어도 `open_link`(§6.4)가 루트 기준으로 정확히 따라간다.
- 섹션 범위: 헤더의 `sourcepos` 시작 줄부터 같은 레벨 이상의 다음 헤더 직전까지. frontmatter 줄이 포함된 절대 줄 번호를 쓰며(§2.3), **해당 미리보기 DOM을 생성한 revision의 텍스트**에서 추출한다.

### 5.5 변경 내역 하이라이트
- 외부 변경 이벤트의 `changedRanges`(새 원문 줄 범위)에 해당하는 블록 바깥 왼쪽 여백에 표시선을 그린다. 외부 변경과 Git 변경 모두 추가는 청록, 수정은 파랑으로 표시한다. 외부 변경선은 본문에 가까운 위치, Git 변경선은 그 왼쪽에 고정한다. 표시를 켜거나 변경점으로 이동해도 본문의 들여쓰기와 줄바꿈은 유지한다.
- 상태줄의 중립색 `외부 변경 N곳` 버튼으로 외부 변경선을 켜고 끈다. 이전/다음 변경점(`F7`/`Shift+F7`)으로 이동하면 버튼에 `외부 변경 현재/전체`를 표시한다.
- 앱 메뉴의 보기에서 변경 기록을 열어 문서 세션의 외부 변경과 앱 저장을 비교한다 (§14.1).
- Git 변경 표시는 별도 상태 바 토글로 켠다(기본 꺼짐). `HEAD` 대비 추가·수정·삭제를 본문 왼쪽 여백에 표시하고 색 범례와 이전·다음 이동을 제공한다(§10 P08 ③).
- 저장소 설정이 지정한 필터·외부 diff를 실행하지 않도록 Git은 시스템 PATH의 실행 파일로 로컬 객체와 경로만 조회한다. 누락된 객체의 원격 가져오기를 막고, 작업 트리 원문은 Rust에서 읽어 뷰어와 같은 인코딩·개행 규칙으로 비교한다. Git 호출마다 3초·출력 2MB 상한을 적용하고, 비교할 파일이나 `HEAD` 원본이 2MB를 넘거나 바이너리면 생략한다.
- 디자인 미리보기와 앱 미리보기는 `?demo=changed`에서 같은 문서의 외부 변경과 Git 변경을 시연한다. [브라우저 확인 절차](docs/VALIDATION.md#브라우저-미리보기)

---

## 6. 파일 처리

### 6.1 저장

#### 6.1.1 저장 절차 (문서별 작업 큐에서 직렬 실행)
1. 요청 `{docId, rev, text, baseHash}`를 받는다. 이미 같은 문서를 저장 중이면 큐에 넣는다. 큐에는 **최신 rev 하나만** 남긴다.
2. 텍스트를 원래 인코딩·BOM·개행으로 **인코딩**한다. 실패하면 중단(§6.3).
3. 디스크 현재 바이트 해시를 확인한다. `baseHash`와 다르면 **쓰지 않고** `ConflictDisk`를 반환한다.
4. **같은 디렉터리**에 고유한 고정 길이 임시 파일(`.mdv-<랜덤>.tmp`)을 `create_new`로 만들어 쓰고, `sync_all`을 호출한다. 원본의 권한(Unix 모드, Windows 읽기 전용 속성)을 복사한다.
5. **교체 직전에 디스크 해시를 다시 확인**한다. 달라졌으면 임시 파일을 지우고 `ConflictDisk`를 반환한다.
6. 원자적으로 교체한다: macOS는 `rename`, Windows는 `ReplaceFileW`(백업 경로 지정). 공유 위반으로 실패하면 100ms 간격으로 최대 3회 다시 시도한다.
7. `saveGen += 1`, `diskHash = 새 해시`, `savedRev = rev` → `Saved{docId, rev, diskHash}`.

#### 6.1.2 실패 시 편집본 보존
- 어느 단계에서 실패하든 **편집기 내용은 그대로 두고** `●`를 유지한다.
- 2단계 이후의 실패, 또는 충돌 상태에서 창을 닫으려 할 때는 **복구 사본**을 남긴다: 앱 데이터 폴더 `recovery/<날짜>/<파일명>-<docId>.md`(UTF-8, 파일명 stem은 UTF-8 문자 경계를 지켜 바이트 상한으로 절단). 다음 실행 때 복구 목록으로 알려 준다. **복구 목록(`RecoveryItem{id, name, date}`)과 저장·복구 오류 응답에는 전체 파일 경로를 노출하지 않는다.** 사용자가 복구 사본 위치를 확인하려 할 때는 `reveal_recovery(id)` 명령으로 Rust가 OS 파일 탐색기에서 연다.
- 읽기 모드의 코드 언어 변경과 체크박스 토글이 충돌하면 기존 디스크본을 유지한다 (§4.5, §14.2).
- **동시 외부 쓰기의 한계**: 5단계 재확인과 6단계 교체 사이(수 ms)에 외부에서 쓰면, 외부 버전은 앱 저장으로 덮어써지고 감시자는 앱 바이트만 읽으므로 **검출·복원할 수 없다.** 수용 시험은 3·5단계에서 감지할 수 있는 외부 쓰기를 검증한다.
- Windows `ReplaceFileW`는 **백업 경로 인자를 지정**해 호출한다. 오류 1176(교체 실패 후 원본 이름 소실 가능) 등 부분 실패 시 원본·임시·백업 경로를 확인해 복구하며, 진단에 필요한 전체 경로는 Rust 로그에만 기록하고 UI 오류 메시지에는 넣지 않는다. 공유 위반 재시도마다 해시를 다시 확인한다. 새 파일·다른 이름 저장은 `create_new` 분기로 처리한다.
- 성공한 저장의 바이트 해시를 **다음 저장의 `baseHash`로 연결**한다(앱 자신의 직전 저장과 충돌하지 않도록). 큐에서 밀려난 저장 요청에도 `Superseded` 종결 응답을 준다.

#### 6.1.3 충돌 해결
- 선택지는 **외부 변경 반영 / 내 변경 유지 / Diff 보기** 세 가지다.
- 기준본, 편집본, 디스크본을 모두 메모리에 보존한다.
- "내 변경 유지"를 고르면 `baseHash = 현재 diskHash`로 바꾸고, 다음 저장에서 디스크본을 덮어쓴다. 덮어쓰기 직전에 한 번 더 확인 대화상자를 띄운다.

### 6.2 감시
- 감시 대상은 **활성 워크스페이스 루트**(재귀)다. `.git/`은 항상 제외하며, **열린 문서 경로 일치는 숨김·제외 규칙보다 먼저 검사**한다(§3.2 우선순위 표). 트리 갱신 이벤트는 숨김·제외 규칙으로 필터한다.
- 루트 안의 열린 문서는 경로로 탭을 찾아 재검사한다. 감시 콜백 밖에서 문서별 요청을 합치고 활성 탭을 우선한다. 동시에 최대 4개를 재검사하고, 배경 탭의 렌더링과 줄 대응은 활성화할 때 계산한다(§14.5).
- **초기 스캔 경쟁 방지**: 새 루트로 전환할 때는 **감시자를 먼저 등록**하고 열린 문서의 해시를 한 번 재확인한 뒤 초기 트리 스캔을 수행한다(큰 루트를 스캔하는 도중 발생한 1회 외부 변경이 유실되지 않게).
- **이벤트는 "다시 읽어 확인하라"는 신호**로만 쓴다. 이벤트를 받으면 최종 경로를 다시 열어 바이트를 읽는다.
  - 다음 경우에는 100ms 간격으로 최대 3회 다시 읽는다: 크기가 계속 변하는 중, 파일이 잠시 없음, UTF-8이 멀티바이트 중간에서 잘려 디코딩 불가(`Unknown`) 상태.
  - 정상 UTF-16 BOM으로의 교체나 재읽기에서도 바이트가 안정된 CP949로의 교체는 작성 중으로 오인하지 않고 정상 인코딩 전환으로 반영한다.
  - 끝까지 실패하면 **마지막 정상본을 유지**하고 상태 바에 표시한다.
  - 연속으로 쓰이는 중에도 갱신 간격이 최대 1초를 넘지 않게 한다(최종본 수렴).
- **자기 저장 식별**: 앱 저장(`save_doc`·`toggle_task`·`set_code_language`)은 문서 `gate` 안에서 디스크를 교체하고 즉시 `diskHash`를 갱신하므로, 직후 도착한 감시 이벤트의 해시가 `diskHash`와 같으면(삭제 후 재생성이 아닌 한) 무시한다. 외부에서 다른 바이트로 바뀐 경우와 삭제 후 같은 바이트로 재생성된 경우는 정상적인 외부 변경으로 처리한다.
- 감시 이벤트가 유실되거나(overflow) 감시자에 오류가 나면 루트를 다시 스캔하고 열린 문서의 해시를 다시 확인한다.

### 6.3 인코딩과 개행

**읽기**
- 문서 크기 상한은 **32MB**(`MAX_DOC_BYTES`)이며 초과 문서는 열거나 저장하지 않는다(`TooLarge`).
1. BOM이 있으면 해당 인코딩으로 판정한다(UTF-8/UTF-16LE/BE). BOM이 있었다는 사실을 기록한다.
2. BOM이 없으면 **엄격한 UTF-8 디코딩**을 시도한다(대체 문자 없이).
3. 실패하면 CP949(EUC-KR 상위 호환) 디코딩을 시도한다. 오류가 없을 때만 받아들이고, 문서를 **"CP949로 추정"** 상태로 연다(상태 바 표시, 인코딩을 바꿔 다시 열 수 있음).
4. 그래도 실패하면 **읽기 전용**으로 열고 경고한다.

**개행**
- `Lf`/`Crlf`/`Mixed`/`None`(개행 없는 한 줄 문서)과 마지막 줄 개행 여부를 기록한다. 단독 `\r`이 포함되면 `Mixed`로 판정한다.
- 저장할 때 `Lf`/`Crlf`는 원래대로 복원한다. `Mixed`는 원래 줄별 개행을 복원할 수 없으므로, **처음 저장할 때 "개행을 LF/CRLF로 통일합니다" 확인**을 받는다.

**저장 인코딩 (§6.1.1 2단계)**
- UTF-8 계열은 BOM 유무를 그대로 유지한다.
- **무편집 저장**(`!mustWrite`이고 내용이 같고 세션 형식과 디스크 형식(`diskInfo`)이 모두 같으며 변환 옵션이 없음)은 쓰기를 생략한다. 원본 바이트가 그대로 유지된다. 충돌 해결("내 변경 유지") 후에는 LF 정규화 텍스트가 같더라도 형식이 다를 수 있으므로 쓰기를 생략하지 않고 선택한 세션 형식으로 덮어쓴다.
- **UTF-16 문서**는 `encoding_rs`의 출력 인코딩이 UTF-8이므로 P03에서 **읽기 전용**으로 연다. "UTF-8로 변환해 편집"만 제공한다.
- **혼합 개행 통일 확인**은 내용이 바뀐 저장에만 적용한다.
- **CP949 문서**: `encoding_rs`로 인코딩한 뒤 **표현할 수 없는 문자가 있다는 오류 플래그가 서면 쓰기를 중단**하고(`EncodingUnrepresentable`, 해당 문자 목록 포함) 묻는다:
  - **"UTF-8로 변환해 저장"**: 원본 인코딩이 바뀐다는 점을 명시
  - **"취소"**: 편집본 유지
  - 숫자 문자 참조(`&#…;`)로 조용히 바꿔 저장하는 일은 **절대 없다.**
- 무편집 상태에서 열었다가 저장하면 **원본 바이트와 같아야 한다**(완료 기준).

### 6.4 링크와 미디어
- **상대 이미지**: `mdlocal` URL로 바꾼다(§2.4). 없는 파일은 경로가 적힌 자리표시자로 표시한다.
- **클립보드 이미지 붙여넣기** (편집 모드):
  - `paste` 이벤트를 capture 단계에서 가로채 `paste_image{docId, rev, insertAt}`을 호출한다.
  - Rust가 `arboard`로 RGBA를 읽고 PNG로 인코딩한다. 한도는 최대 8192×8192px, 결과 50MB.
  - 저장 위치는 `./assets/<문서명>-<YYYYMMDD-HHMMSS>-<순번>.png`이고, `create_new`로 만든다. 이름이 충돌하면 순번을 올린다.
  - 응답에 `docId`, `rev`, `insertAt`이 들어 있다. **docId가 다르면 삽입하지 않는다.** rev가 바뀌었으면 `insertAt`을 편집 변경분에 맞춰 보정해 삽입한다(CM6 위치 매핑).
  - 클립보드가 사용 중이거나 이미지가 아니면 토스트로 알리고 기본 붙여넣기로 넘긴다.
- **링크 클릭** (JS가 가로챔):
  - `http`, `https`, `mailto` → `open_external`
  - 상대 `.md`·`.markdown`(및 선행 `/` 루트 기준 경로) → `open_link`(현재 루트 안에서만 허용). 현재 탭이 `Clean`이면 교체할 수 있다. 미저장 상태나 Cmd/Ctrl+클릭·가운데 클릭에서는 새 탭을 사용한다. 이미 열린 대상은 해당 탭으로 전환한다. `#fragment`를 유지해 해당 제목으로 스크롤·도착 강조한다.
  - `#anchor` → 부드러운 스크롤·도착 강조
  - 그 밖의 로컬 파일 → `reveal_path`
  - 그 외 스킴 → 무시
- **드래그 앤 드롭**: `WindowEvent::DragDrop`에서 받은 파일을 §8.1 규칙으로 연다. 동일 루트의 여러 Markdown 파일은 각각 탭으로 열고, 폴더를 받으면 루트 전환 경로를 사용한다.

### 6.5 테마, 읽기 화면, 인쇄
- 다크 모드에서는 본문·블록 편집기와 텍스트 입력란의 삽입 커서를 흰색으로 표시한다.
- **테마**: 시스템 다크/라이트를 따라가며, 문서 메뉴·단축키(`Cmd/Ctrl+Shift+D`)로 **시스템 → 라이트 → 다크**를 순환해 고정할 수 있다(선택은 기기별로 저장).
- **테마 변수와 색 계층**: 앱 자체 스타일(`ui/app.css`, `:root` 토큰 선언 제외)은 테마 변수만으로 색을 지정한다(하드코딩 색 0건). 셸(UI)과 문서(종이) 색을 층으로 나눈다. 링크·인라인 코드·코드 블록은 색으로, 목록·굵게는 들여쓰기와 굵기로 구분한다. 일반 인용문은 얇은 중립색 세로선과 들여쓰기로 구분한다. Markdown 알림은 중립 배경에 아이콘과 제목을 표시하며, `Warning`과 `Caution`은 아이콘과 제목에만 의미색을 쓴다. 문서 안 가로선 굵기는 하나로 통일한다.
- **Windows 다크 글자색**: 문서 제목·본문·편집기와 탭·파일 트리·목차·메뉴의 글자에 같은 회색 계층을 적용한다. 링크 글자는 채도가 낮은 파랑을 쓴다. 아이콘·선택 표시·컨트롤은 공통 다크 팔레트를 사용한다. 시스템 다크와 수동 다크에 같은 값을 적용한다.
- **본문 폭 4단계**: 좁게(640px)·보통(780px)·넓게(1080px)·아주 넓게(1360px)를 설정·문서 메뉴·단축키(`Cmd/Ctrl+Shift+L`)로 전환하고 기기별로 저장한다. 화면과 인쇄가 같은 `--doc-max-w` 변수를 쓰되, `@media print`에서는 `max-width: min(var(--doc-max-w), 100%)`로 용지 인쇄 가능 폭을 넘지 않게 제한한다.
- **설정 팝업**: 좌측 파일 트리 하단의 **설정** 버튼이나 `Cmd/Ctrl+,`로 창 중앙에 연다. 팝업은 최대 648×680px이며 창이 작으면 가용 영역에 맞춰 줄어든다. 왼쪽에 **화면·편집·파일 탐색** 카테고리, 오른쪽에 상세 설정을 배치한다. 키보드 방향키로 카테고리와 그룹의 선택을 바꿀 수 있다.
  - **앱 정보**: 모든 카테고리 아래 고정된 하단 영역에 현재 앱 패키지 버전을 표시한다. 온라인에서 Glide의 릴리스 노트를 기본 브라우저로 열 수 있다. 앱 내 업데이트를 지원하는 빌드에서는 **업데이트 확인**으로 현재 플랫폼에 설치할 수 있는 새 버전을 확인한다(§9.4).
  - **화면**: 테마·본문 폭·글자 크기·줄 간격은 가로 폭 `min(324px, 100%)`의 아이콘 선택 버튼을 쓴다. **본문 글꼴**은 내용 폭에 맞는 선택 상자를 쓴다. 긴 코드 블록 자동 접기, 라이브 프리뷰 편집, 미니맵 표시, 목차 항상 표시, 패널 너비 기본값 복원을 제공한다.
  - **편집**: **편집 기본 보기**(원문만·나란히 분할), **원문 자동 줄 바꿈**(기본 켜짐), **분할 편집 스크롤 연동**(기본 켜짐), **본문 직접 편집**(문서 속성 편집 및 라이브 프리뷰를 끈 읽기 화면의 `F2`, 기본 켜짐)을 제공한다.
  - **파일 탐색**: **숨김 폴더 표시**를 제공한다.
  - 위 설정은 기기별로 저장(`localStorage` 및 `session.json`)하며 프로토타입(`/preview`)에도 같은 구성을 반영한다.
- **글자 크기 체계**: 앱 셸은 11·12·13·14px 네 단계를 쓰고, 11px는 단축키·개수·배지 같은 보조 표시에만 쓴다. 대화상자 제목과 검색 입력은 16px다. 문서는 본문 16px를 기준으로 H1 2em(32px), H2 1.5em(24px), H3 1.1875em(19px), H4 1em의 비율을 쓴다. 앱은 크기를 `ui/app.css`의 `--fs-*`·`--doc-*` 토큰으로만 지정하고(인쇄 `pt` 값과 문서 안 `em` 상대값 제외), 프로토타입도 같은 값을 쓴다.
- **바탕 색**: 셸·문서 바탕, 구분선, 코드·표 머리·인용 바탕, 탭·목차·미니맵 바탕은 색조 없는 중립 회색을 쓴다. 색은 강조색·링크·상태·의미색에만 둔다. 라이트·다크 모두 같은 규칙이다.
- **본문 글자색**: 문서 본문은 제목과 같은 기본 글자색(`--doc-text`)을 쓰고, 제목은 크기와 굵기로 구분한다. 보조 글자색(`--doc-text-secondary`)은 인용문·알림 본문과 셸 UI에 쓴다.
- **본문 제목**: H2는 글자 크기와 상하 여백으로 구분한다.
- **본문 세부 조판**: 고정폭 글꼴은 `ui-monospace`·SF Mono·Menlo를 먼저 두고 Cascadia Mono·Consolas로 이어, macOS에서 Courier로 대체되지 않게 한다. 한글 조판 글꼴은 문단뿐 아니라 목록·표·인용·속성 값에도 쓴다. 인라인 코드는 테두리 없이 옅은 바탕으로만 구분하고, 링크는 여러 줄에 걸쳐도 이어지는 옅은 밑줄을 쓴다. 표는 숫자 폭을 고정하고 셀을 위쪽에 맞추며, 마우스를 올린 행을 옅게 표시한다. 코드 블록 머리줄은 코드 바탕과 같은 색으로 두고 줄 번호 칸을 가는 선으로 나눈다. 알림 제목 앞에는 유형별 SVG 아이콘을 표시한다.
- **본문 글꼴**: 시스템 고딕(기본)·나눔고딕·나눔스퀘어 네오·Roboto·Noto Sans·시스템 명조·나눔명조·D2Coding 중에서 고른다. 선택 상자에는 고딕 계열, 명조 계열, D2Coding 순으로 둔다. 글꼴 파일은 앱에 내장하지 않고 OS에 설치된 글꼴을 이름으로 불러온다.
  - **시스템 고딕**: 위 한글 조판 글꼴(`"Glide Hangul"`, `--sans`)을 그대로 쓴다. 목록에서는 **기본값**으로 표시하고, 닫힌 버튼에는 실제 글꼴을 붙여 "기본값 · 맑은 고딕"(Windows) 또는 "기본값 · 산돌고딕"(macOS)으로 표시한다. 항상 선택할 수 있다.
  - **시스템 명조**: OS 기본 한글 명조를 쓴다. macOS는 `AppleMyungjo`(이름 "시스템 명조"), Windows는 `Batang`·`바탕`(이름 "바탕", Windows 한국어 추가 글꼴). 앱이 설치하지 않는다. 감지되지 않으면 항목을 비활성으로 두고 상태에 "없음"을 표시한다(버튼 없음). 영문은 같은 글꼴의 영문을 쓰고, 뒤에 `serif`, `--sans` 순으로 대체한다.
  - **글꼴 이름**: 나눔고딕 `NanumGothic`·`나눔고딕`, 나눔스퀘어 네오 `NanumSquare Neo`·`NanumSquare Neo TTF`·`NanumSquare Neo OTF`·`NanumSquare Neo Variable`·`나눔스퀘어 네오 TTF`, 나눔명조 `NanumMyeongjo`·`나눔명조`, D2Coding `D2Coding`. 각 목록 뒤에 `--sans`를 둬서 글꼴이 없으면 시스템 고딕으로 대체된다. macOS는 서체 관리자에서 나눔고딕·나눔명조를 무료로 받을 수 있으며, 이미 받은 경우 설치된 것으로 감지된다.
  - **적용 범위**: 문단·목록·표·인용·속성 값과 제목. 수식·다이어그램·앱 UI는 바꾸지 않는다. 시스템 고딕일 때 제목은 기존처럼 `--sans`를 쓴다.
  - **Roboto·Noto Sans**: 각각 `Roboto`, `Noto Sans` 이름으로 설치를 확인한다. 글꼴에 없는 문자는 시스템 고딕으로 표시한다. 설치되지 않은 항목에는 **내려받기 ↗** 버튼을 표시하고 [Roboto](https://fonts.google.com/specimen/Roboto) 또는 [Noto Sans](https://fonts.google.com/specimen/Noto+Sans)의 Google Fonts 페이지를 기본 브라우저에서 연다. OS에 직접 설치하며 목록을 다시 열 때 감지 상태를 갱신한다.
  - **설치 확인**: 설정 팝업을 열 때와 설치 직후 글자 폭 측정(캔버스 `measureText`)으로 설치 여부를 확인한다. 기준 글꼴(`monospace`·`serif`·`sans-serif`) 중 **하나라도** `"후보", 기준` 폭이 기준 단독 폭과 다르면 설치로 본다(기준 글꼴의 한글 대체가 후보와 같을 수 있으므로 모두 달라야 한다는 조건은 쓰지 않는다).
  - **선택 상자**: 네이티브 `<select>` 대신 직접 만든 선택 상자를 쓴다(항목 안에 버튼을 넣어야 하므로). 닫힌 상태는 설정 줄 오른쪽 끝에 붙은 **내용 폭** 버튼(현재 글꼴 이름 + 펼침 화살표 ⌄)으로, 옅은 바탕과 둥근 모서리를 두고 세그먼트와 같은 높이를 쓴다. 이름은 그 글꼴로 표시한다. 누르면 버튼 바로 아래(공간이 없으면 위)에 목록이 열리며, 목록은 내용 폭(최소 버튼 폭)으로 버튼의 **오른쪽 끝에 맞춘다**. 목록은 둥근 모서리·그림자의 떠 있는 판이고 항목은 넉넉한 높이(약 32px)와 둥근 강조 배경을 쓴다.
    - **항목**: 한 줄에 글꼴 하나. 왼쪽에 글꼴 이름(그 글꼴로 표시), **오른쪽 끝 한 칸**에 상황에 따라 선택 표시 또는 상태를 둔다. 선택한 항목은 강조 배경과 오른쪽 ✓(강조색)로 표시한다. 설치되었지만 선택하지 않은 항목은 오른쪽 칸을 비운다. 고딕·명조·D2Coding 묶음 사이에는 얇은 구분선을 둔다. 설치되지 않은 글꼴은 이름을 흐리게 표시하고 선택할 수 없으며(`aria-disabled`), 오른쪽 칸에 나눔고딕·나눔스퀘어 네오·나눔명조는 **설치**, Roboto·Noto Sans·D2Coding은 **내려받기 ↗** 버튼을 둔다. D2Coding의 내려받기 페이지는 `https://github.com/naver/d2-coding-font/releases/latest`다. 설치 중에는 "설치 중…", 설치했지만 아직 감지되지 않으면 "다시 시작 필요", 실패하면 짧은 오류 문구(전체 이유는 `title`)를 표시한다.
    - 설치 버튼이 보이면 목록 아래에 나눔 글꼴 설치 안내를 표시한다. 내려받기 버튼이 보이면 OS에서 직접 설치하는 방법과 목록을 다시 여는 방법을 안내한다.
    - **키보드·접근성**: 닫힌 버튼은 `aria-haspopup="listbox"`·`aria-expanded`, 목록은 `role="listbox"`, 항목은 `role="option"`·`aria-selected`. 열린 상태에서 위·아래 화살표로 항목 이동(비활성 항목에도 머물러 상태 버튼에 접근 가능), `Enter`·`Space`로 선택하고 닫기, `Esc`로 닫고 버튼에 포커스, 바깥 클릭으로 닫기. 항목 안의 설치·내려받기 버튼은 `Tab`으로도 이동할 수 있다. `Esc`는 설정 팝업 전체를 닫지 않고 목록만 닫는다.
  - 저장한 글꼴이 나중에 없어지면 화면은 시스템 고딕으로 대체되고, 설정에는 시스템 고딕을 선택한 것으로 표시한다(저장값은 유지).
- **글꼴 설치**: `font_install`(§2.5)이 나눔고딕·나눔스퀘어 네오·나눔명조의 공식 TTF를 내려받아 현재 사용자 계정에 설치한다. 관리자 권한을 요구하지 않는다.
  - **출처 고정**: 내려받을 URL·파일 이름·크기·SHA-256은 Rust 코드에 고정한다. JS는 글꼴 식별자(`nanum-gothic`/`nanum-square`/`nanum-myeongjo`)만 넘기며 URL·경로를 넘길 수 없다. HTTPS만 쓰고, 크기 초과(파일당 8MB)·해시 불일치면 쓰지 않고 실패한다.

    | 식별자 | 파일 | URL | 크기 (bytes) | SHA-256 |
    |---|---|---|---:|---|
    | `nanum-gothic` | `NanumGothic.ttf` | `https://hangeul.pstatic.net/hangeul_static/webfont/NanumGothic/NanumGothic.ttf` | 3,410,172 | `10dc859dc65fe34a9e41ce55755605ca76f46170d4e829e17501038981bb2084` |
    | `nanum-gothic` | `NanumGothicBold.ttf` | `https://hangeul.pstatic.net/hangeul_static/webfont/NanumGothic/NanumGothicBold.ttf` | 4,642,244 | `454eb3f503f377782a99eb84fc4bb7dde22a0f075d41b47427737f2985053bc9` |
    | `nanum-square` | `NanumSquareNeoTTF-bRg.ttf` | `https://hangeul.pstatic.net/hangeul_static/webfont/NanumSquareNeo/NanumSquareNeoTTF-bRg.ttf` | 2,189,832 | `febd47394486a7dade8980461238fed53c5cbf4b9cb2791957d56f58feacdff7` |
    | `nanum-square` | `NanumSquareNeoTTF-cBd.ttf` | `https://hangeul.pstatic.net/hangeul_static/webfont/NanumSquareNeo/NanumSquareNeoTTF-cBd.ttf` | 2,173,448 | `1bfcb932c60974155d2e30bf8be9b0dd36f6a4a1868e24e2af2ccde2790c3140` |
    | `nanum-myeongjo` | `NanumMyeongjo.ttf` | `https://hangeul.pstatic.net/hangeul_static/webfont/NanumMyeongjo/NanumMyeongjo.ttf` | 2,536,032 | `eb4a9de3022ed2744c062a4c45332e87715462bf72f35edc34fe84529b4ac13d` |
    | `nanum-myeongjo` | `NanumMyeongjoBold.ttf` | `https://hangeul.pstatic.net/hangeul_static/webfont/NanumMyeongjo/NanumMyeongjoBold.ttf` | 4,638,736 | `cf4e037a3b0f179715a7d8563d507f952858bc6e00092c5c69ef81af2e3be1f1` |

  - **설치 위치**: macOS는 `~/Library/Fonts/`, Windows는 `%LOCALAPPDATA%\Microsoft\Windows\Fonts\`에 같은 이름으로 쓴다(임시 파일에 받은 뒤 검증하고 이름 바꾸기). 같은 이름의 파일이 이미 있고 해시가 같으면 다시 받지 않는다. 다르면 덮어쓰지 않고 실패한다.
  - **등록**: Windows는 `HKCU\Software\Microsoft\Windows NT\CurrentVersion\Fonts`에 `<글꼴 이름> (TrueType)` = 전체 경로를 기록하고 `AddFontResourceW` 후 `WM_FONTCHANGE`를 알린다. macOS는 사용자 글꼴 폴더에 두는 것으로 등록되며, 실행 중인 앱에서 바로 쓰도록 Core Text 등록(`CTFontManagerRegisterFontsForURL`, 프로세스 범위)을 시도한다. 등록 실패는 설치 실패로 보지 않는다.
  - **화면**: 선택 상자 항목의 설치 버튼은 진행 중 "설치 중…"으로 바뀌고 다른 설치 버튼과 함께 비활성화된다. 설치 중에도 목록은 열린 채로 둔다. 성공하면 설치 여부를 다시 확인해 항목을 활성화하고 해당 글꼴을 선택한다. 다시 확인해도 보이지 않으면 "앱을 다시 시작하면 적용돼요"를 표시한다. 실패하면 이유(네트워크, 크기·해시 불일치, 쓰기 실패)를 한국어로 표시한다.
  - 앱은 글꼴을 제거하지 않는다. 글꼴 라이선스(SIL OFL 1.1)는 원 배포처 고지를 따른다.
- **코드 글꼴**: D2Coding이 설치되어 있으면 코드 블록·인라인 코드·원문 편집기와 앱의 고정폭 표시에 먼저 쓴다(`--mono` 맨 앞). 없으면 위 고정폭 글꼴 목록으로 대체한다. 내보내기 HTML은 시스템 글꼴을 유지한다.
- **UI 규칙**: 아이콘 버튼 누름 영역은 24×24 이상, 모든 아이콘 버튼에 `aria-label`을 두고 같은 선 굵기의 SVG만 사용한다(이모지·문자 아이콘 금지). 툴팁은 페이드 없이 표시하며, 숨은 동작(섹션 도구 등)과 주요 툴바 동작은 문서 메뉴·단축키로도 실행할 수 있다. 상태 바와 읽기|편집 전환은 유지한다.
- **툴바 구성**: 앱 메뉴·사이드바·뒤로/앞으로는 왼쪽에 고정한다. 미리보기·Markdown 편집 버튼 묶음은 열린 사이드바 오른쪽 끝의 여백에 맞춰 너비 조절을 따라가고, 사이드바가 접히면 탐색 버튼 옆에 둔다. 파일·문서 검색은 사이드바와 앱 메뉴에서 열고, 관련 링크는 앱 메뉴의 **이동**에 배치한다. 파일명은 탭과 문서 상단 상대 경로에서 확인한다.
- 앱 메뉴의 **파일**에는 새 문서·파일/폴더 열기·탭 닫기, **편집**에는 읽기/편집 전환·저장·스크롤 연동, **보기**에는 미리보기·원문·분할 보기·변경 기록, **이동**에는 검색·찾기·관련 링크를 둔다. 테마·본문 폭·미니맵 등은 사이드바 설정에서 바꾼다.
- 디자인 프리뷰는 앱 메뉴의 분류, 항목 이름과 순서, 단축키 표기를 실제 앱에 맞춘다. 프리뷰가 지원하지 않는 동작은 항목을 비활성화한다. 샘플 문서 상태는 프리뷰 주소에서 지정한다.
- **상태줄**: 왼쪽에 인코딩·개행, 저장 상태와 필요 시 저장 단축키, 작성 중 표시, 외부 변경점과 이동 버튼, 일반 피드백(`#status`)을 표시한다. 마지막 수정 시각은 오른쪽 끝에 표시하고 파일 저장 성공 응답에 따라 갱신한다. 수정 시각을 알 수 없으면 숨긴다.
- 프로토타입은 편집 중·미저장·저장됨·저장 실패·외부 작성 중·충돌을 하단에 표시한다. `미저장` 옆에 저장 단축키를 두며, 외부 변경 건수 옆의 이전·다음 버튼으로 변경점을 탐색한다. 하단의 충돌 해결 버튼은 본문 알림으로 이동한다. 수정 시각은 샘플 저장과 함께 브라우저에 기록한다.
- **저장 실패·외부 변경 충돌**: 본문 상단 알림에 제목, 설명, 다시 저장하거나 충돌을 해결하는 버튼을 표시한다. 미저장 닫기 확인에는 파일명과 취소, 저장하지 않고 닫기, 저장 후 닫기를 표시하고 취소에 초기 포커스를 둔다.
- **절제된 시각 언어**: 주 버튼은 단색 강조색(그라데이션·발광 그림자 금지), 상태 표시는 깜빡임 없이, 카드 모서리는 8px·대화상자 10px 이하. 표 복사 도구는 표에 마우스를 올리거나 포커스했을 때만 표 오른쪽 위에 나타난다(§4.6). 일반 글자 대비 4.5:1 이상. 한글 본문은 어절 단위로 줄바꿈한다(`word-break: keep-all`).
- **인쇄**: 네이티브 `print_doc` 명령으로 연다. macOS WKWebView는 `window.print()`를 무시한다.
- `@media print`: 패널·툴바·버튼을 숨기고 흰 배경으로 바꾼다. 다이어그램·코드에 `break-inside: avoid`를 주고, 접힌 섹션과 코드는 펼쳐서 출력한다.
- 인쇄 대화상자와 "PDF로 저장" 결과를 양쪽 OS에서 검증한다(P01·P02 완료 기준).

---

## 7. 단축키

- **네이티브 메뉴 바 (§3.1)**: 메뉴에 플랫폼별 단축키를 표시한다. 문서 찾기의 편집기 포커스 분기와 패널 토글의 한글 키 처리를 보존한다. 네이티브 가속키가 처리한 동작은 웹뷰에서 중복 실행하지 않는다. `Cmd/Ctrl+W`는 활성 탭을 닫는다. 창 닫기 메뉴는 열린 탭의 미저장 확인을 거친다.

| 기능 | macOS | Windows | 편집기 포커스 처리 |
|---|---|---|---|
| 사이드바 / 우측 패널 | `Cmd+\` / `Cmd+Shift+\` | `Ctrl+\` / `Ctrl+Shift+\` | 앱 우선(캡처 단계 1회 실행, `e.code === 'Backslash'`로 `|`·`₩` 호환) |
| 뷰어/편집 전환 | `Cmd+E` | `Ctrl+E` | 앱 우선 (Shift 구분) |
| 문서 검색 / 전체 검색 | `Cmd+F` / `Cmd+Shift+F` | `Ctrl+F` / `Ctrl+Shift+F` | `Cmd/Ctrl+F`는 공통 한 줄 찾기를 열고 편집 원문을 검색 |
| 문서에서 바꾸기 | `Cmd+Option+F` | `Ctrl+H` | 문서 내 찾기의 바꾸기 행을 연다(§3.4) |
| 빠른 열기 / 파일 열기 / 폴더 열기 | `Cmd+K` / `Cmd+O` / `Cmd+Shift+O` | `Ctrl+K` / `Ctrl+O` / `Ctrl+Shift+O` | 앱 우선 |
| 저장 / 다른 이름으로 저장 | `Cmd+S` / `Cmd+Shift+S` | `Ctrl+S` / `Ctrl+Shift+S` | 앱 우선 |
| 외부 편집기에서 열기 | `Cmd+Shift+E` | `Ctrl+Shift+E` | 읽기 위치 또는 편집 커서 줄 (§14.3) |
| 인쇄 | `Cmd+P` | `Ctrl+P` | 앱 우선 |
| 탭 닫기 / 다시 열기 | `Cmd+W` / `Cmd+Shift+T` | `Ctrl+W` / `Ctrl+Shift+T` | macOS는 네이티브 메뉴, Windows는 웹뷰 캡처 핸들러가 활성 탭을 닫음(§14.5) |
| 다음 / 이전 탭 | `Ctrl+Tab` / `Ctrl+Shift+Tab` | `Ctrl+Tab` / `Ctrl+Shift+Tab` | 두 플랫폼 모두 Ctrl |
| N번째 / 마지막 탭 | `Cmd+1`–`Cmd+8` / `Cmd+9` | `Ctrl+1`–`Ctrl+8` / `Ctrl+9` | 앱 우선 |
| 뒤로 / 앞으로 | `Cmd+[` / `Cmd+]` (보조 `Alt+←` / `Alt+→`) | `Alt+←` / `Alt+→` | 편집기 포커스 안 `Cmd+[`/`]`는 CM6 들여쓰기 보존. 편집기 밖 및 `Alt+←`/`→`는 앱 히스토리 |
| 본문 폭 / 테마 / 숨김 폴더 | `Cmd+Shift+L` / `Cmd+Shift+D` / `Cmd+Shift+.` | `Ctrl+Shift+L` / `Ctrl+Shift+D` / `Ctrl+Shift+.` | 앱 우선 |
| 새 내용 따라가기 / 스크롤 연동 | `Cmd+Shift+B` / `Cmd+Shift+Y` | `Ctrl+Shift+B` / `Ctrl+Shift+Y` | 앱 우선 |
| 다음 / 이전 변경점 | `F7` / `Shift+F7` | `F7` / `Shift+F7` | 앱 우선 |

- 키 판정은 `(e.metaKey || e.ctrlKey)`로 한다. 툴팁에는 OS에 맞춰 `⌘` 또는 `Ctrl`을 표시하고, Windows 한국어 키보드를 위해 `\`와 `₩`를 함께 적는다.
- 앱 우선 단축키는 `document` 캡처 단계에서 처리하고 `stopPropagation()`으로 편집기 기본 바인딩(`Cmd/Ctrl+Shift+\`의 CM6 괄호 이동 등)과 중복 실행되지 않게 한다.

---

## 8. 앱 수준 기능

### 8.1 열기 요청 단일 경로 (`open_queue.rs`)
모든 "열기" 요청을 하나의 흐름으로 처리한다.
- **입력원**:
  - 최초 실행 `argv`
  - macOS `RunEvent::Opened { urls }`(`file:` URL → OS 경로)
  - Windows 두 번째 실행(single-instance 콜백의 `args`, `cwd` — 상대 경로는 `cwd` 기준으로 해석)
  - 드래그 앤 드롭, 열기 대화상자, 링크, 최근 파일
- **흐름**:
  1. 요청을 대기열에 넣는다.
  2. UI가 아직 준비 전이면 `app_ready`까지 보관한다.
  3. `open://request` 이벤트를 보낸다.
  4. JS가 `open_doc`을 호출한다. 루트 전환이 필요하면 탭별 미저장 확인을 거쳐 같은 요청 ID를 다시 사용한다.
- **우선순위**: 명시적 파일 요청(인수·Finder·드롭)의 문서를 활성화한다. 같은 루트에 저장된 나머지 탭은 배경으로 복원한다.
- **여러 파일**: 같은 루트의 파일은 각각 탭으로 열고, 다른 루트의 요청은 사이드바 상단의 열기 대기 목록에 남긴다.
  - 미저장 확인 취소나 저장 실패로 전환을 승인하지 않았으면 목록에 요청을 유지한다. 소비된 요청은 열기 성공 여부와 관계없이 목록에서 지운다.
- Windows 두 번째 실행이 오면 기존 창을 앞으로 가져오고 같은 열기 규칙을 적용한다.

### 8.2 기타

- **문서가 없는 화면**: 로고(64px), 제목, 설명, 버튼, 단축키 안내, 최근 문서 순으로 가운데 정렬한다. 제목은 셸 최대 글자 크기(`--fs-xl`)·굵게, 설명은 보조 글자색으로 둔다. 상태별 문구와 버튼은 다음과 같다.

  | 상태 | 제목 | 설명 | 기본 버튼 / 보조 버튼 |
  |---|---|---|---|
  | 작업 폴더 없음 | Markdown 문서 열기 | 기술 문서를 읽고 편집하는 마크다운 앱이에요. 파일이나 폴더를 열거나 창으로 끌어다 놓으세요. | 파일 열기 / 폴더 열기 |
  | 폴더 트리 준비 중 | 불러오는 중… | (없음) | 파일 열기 / 폴더 열기 |
  | 폴더에 Markdown 문서 없음 | 이 폴더에 문서가 없어요 | 새 Markdown 문서를 만들거나 다른 폴더를 여세요. | 새 문서 / 다른 폴더 열기 |
  | 폴더에 문서 있음 | 문서를 선택하세요 | 왼쪽 목록에서 고르거나 파일, 문서 검색으로 찾으세요. | 파일 열기 / 폴더 열기 |

  - 작업 폴더가 없으면 파일 트리를 접어 시작한다. 상단 사이드바 버튼으로 빈 트리를 열 수 있다. 작업 폴더가 열리면 저장된 사이드바 상태를 적용하고, 저장값이 없으면 트리를 펼친다.
  - "새 문서"는 사이드바의 새 문서 버튼과 같은 동작(작업 폴더 최상위에 `create_doc`)을 실행한다.
  - 단축키 안내는 파일 열기·폴더 열기·파일, 문서 검색을 항목별로 나누고, 키는 `<kbd>` 칩(테두리·옅은 바탕)으로 표시한다.
  - 최근 문서는 최대 5개를 파일 아이콘, 이름, 상위 폴더 이름(보조 글자색, 오른쪽 정렬) 순으로 한 줄에 표시하고, 기존 세션의 불투명 ID와 일회성 요청으로 연다. 목록 폭은 최대 420px다. 상위 폴더 이름은 `SessionView.recent[].parentName`으로 받으며 전체 경로는 WebView에 전달하지 않는다.
- **세션 필드**: `session_load`·`session_save`는 선택 필드로 `sidebarHidden`, `rightHidden`, `rightWidth`(80~240px 정수, 화면에서는 160px 상한 적용), `sideWidth`(160~340px), `docWidth`(`narrow`/`normal`/`wide`/`xwide`), `docFont`(`system`/`nanum-gothic`/`nanum-square`/`roboto`/`noto-sans`/`system-serif`/`nanum-myeongjo`/`d2coding`), `theme`(`system`/`light`/`dark`), `editor`, `showHidden`, `autoOpenTabs`, 문서별 `anchors`(최대 100개), 루트별 `tabs`(최대 20개 루트)를 다룬다. 창 위치·크기(`window`)는 `640×400`~`8000×6000` 범위에서 검증해 저장·복원한다. 폴더 응답과 트리 이벤트는 `rootGen`으로 연결한다(§2.5). 활성 루트가 없는 상태에서 `--root` 없이 파일을 열면, 파일이 마지막 작업 폴더(`last_root`) 안에 있을 때 그 루트를 재사용한다.

- **창 복원**: 종료 시 마지막 일반 창의 위치와 크기, 최대화 여부를 저장한다. 최대화한 채 종료하면 다음 실행에서 최대화하고, 복원 버튼을 누르면 마지막 일반 창 크기로 돌아간다. 최소화 및 전체화면으로 바뀌기 전의 창 배치를 사용한다.

- **앱 실행 CLI**: `glide [파일|폴더] [--root <dir>]` (`--root=<dir>` 및 `--` 위치 인수 구분 지원). [앱을 열지 않는 문서 검증 CLI](#1417-문서-검증-cli와-mcp)는 후속 후보다.

| 입력 형태 | 최종 루트 | 활성 문서 | 비고 |
|---|---|---|---|
| `--root <dir>` 단독 | `<dir>` | 해당 폴더의 마지막 활성 탭 또는 빈 화면 | 해당 폴더에 저장된 탭 목록을 복원 |
| `--root <dir> <파일>` (루트 안) | `<dir>` | `<파일>` | 상대 파일 경로는 cwd → `<dir>` 순으로 해석 |
| `--root <dir> <파일>` (루트 밖) | 기존 유지 | 변경 없음 (오류 `PathDenied`) | 명시 `--root`가 있으면 §2.6.3 자동 루트 전환 미적용 |
| `--root <없는경로>` 또는 파일 지정 | 기존 유지 | 변경 없음 (오류 `NotFound`/`PathDenied`) | |
| `--root` 값 누락 (끝 토큰·빈 값) | 지정 없음으로 처리 | 대상 파일의 부모 폴더 | 무시 |
| Windows 두 번째 실행 상대 경로 | `cwd` 기준 해석 결과 | 기존 창에 전달 | 루트를 바꿀 때 열린 탭의 미저장 확인 |

- **세션**: 최근 파일 20개와 작업 폴더 8개를 별도 한도로 기억한다. 명시적으로 폴더를 열거나 파일 열기로 루트가 정해지면 해당 작업 폴더를 기록한다. 창 위치·크기, 패널 상태, 문서별 스크롤 앵커(§5.3 형식), 테마, 외부 편집기 선택과 작업 폴더별 탭 목록·순서·활성 탭도 Tauri의 앱 데이터 경로에 저장한다. 최근 폴더는 이름과 불투명 ID로 전달하고, 이름이 겹치면 상위 폴더 이름을 표시한다.
- **문서 이동 히스토리**: 뒤로/앞으로.
- **최근 폴더 기록 제거**: 세션 저장소에서 해당 폴더 항목만 지우고 실제 폴더·파일, 최근 문서, 루트별 탭과 마지막 세션은 보존한다. 제거한 폴더를 다시 열면 최근 목록에 기록한다.
- **상태 바**: 인코딩, 개행, 단어 수, 읽기 시간과 수정 시각을 표시한다. 외부 쓰기가 진행 중이거나 열린 파일이 사라지면 해당 상태를 표시한다. 파일명은 탭과 본문 상단 상대 경로에 표시한다.

---

## 9. 아이콘·배포

### 9.1 앱 아이콘 (확정: "날다람쥐")
- 차콜 배경 판("Soft Dark", 위 `#23243A` → 아래 `#0D0E1A`)에 활공하는 날다람쥐 캐릭터를 얹는다. 판 위치와 모서리는 1024 캔버스 기준 100~924, 반지름 186이고, 판 바깥은 투명하다.
- **원본**: `packaging/icon/icon-1024.png`. 캐릭터는 ChatGPT로 만든 이미지(`packaging/icon/character/original-chatgpt.png`)에서 분리했다.
  - `character/extract-character.py`가 원본에서 캐릭터만 분리해 `character/character.png`를 만들고, `character/compose-icon.py`가 이를 차콜 판에 얹어 `icon-1024.png`를 만든다.
  - 두 스크립트는 `uv run --with`로 외부 패키지(OpenCV, Pillow, NumPy)를 받아 실행한다. 아이콘을 바꿀 때만 실행하며, 앱 빌드에는 필요 없다.
- **Windows 아이콘**: 작업표시줄에서 캐릭터가 아이콘 너비를 최대한 쓰도록 투명 배경에 날다람쥐를 배치한다. 캐릭터의 투명 여백을 잘라내고 정사각형 캔버스에 중앙 정렬한 뒤 16·24·32·48·64·128·256px로 축소한다. `python packaging/icon/build-windows-icon.py`(Pillow)가 `packaging/icon/icon.ico`와 `src-tauri/icons/icon.ico`에 같은 파일을 생성한다.
- **재생성**: `packaging/icon/build-icons.sh`(macOS 도구 + python3 + Pillow)가 `icon-1024.png`에서 `icon-256.png`와 `icon.icns`를 만든 뒤 Windows용 ICO 생성 스크립트를 실행한다. 빈 화면 로고 `ui/icon.png`는 공통 디자인을 사용한다.
- **빈 화면 로고 테두리**: 다크 테마에서는 차콜 판이 배경과 섞이므로 판 윤곽(투명 여백 제외)을 따라 1px 테두리를 그린다. 색은 `--logo-ring` 토큰(다크 `--doc-border-strong`, 라이트 `transparent`)이다.
- 이전 아이콘("Soft Dark" 보라 "M"과 핑크 노드)의 원본은 `packaging/icon/options/soft-dark-m.svg`에 보관한다.
- **Tauri 적용**: `cargo tauri icon packaging/icon/icon-1024.png`로 `src-tauri/icons/` 세트를 만들고 Windows용 ICO 생성 스크립트를 다시 실행한다. `bundle.icon`에 지정된 ICO는 Windows 실행 파일과 창 아이콘에 적용된다.
- 배포 빌드는 **커밋된 아이콘 산출물**을 그대로 쓰고, 재생성 스크립트는 아이콘을 바꿀 때만 실행한다.

### 9.2 파일 연결 (`bundle.fileAssociations`)
```json
[{ "ext": ["md", "markdown"], "name": "Markdown Document", "role": "Editor",
   "mimeType": "text/markdown", "description": "Markdown document" }]
```
- **macOS**:
  - `tauri.conf.json` 번들 설정은 최소 macOS `12.0`(`minimumSystemVersion`), `hardenedRuntime: true`를 사용한다.
  - Info.plist 문서 타입이 생성된다. Markdown UTI(`net.daringfireball.markdown`) 인식이 최소 지원 macOS에서 보장되는지 확인한다. 안 되면 `UTImportedTypeDeclarations`를 추가한다(§13).
  - 기본 앱 지정: Finder 정보 가져오기 → 다음으로 열기 → 모두 변경.
- **Windows**:
  - NSIS 설치기는 현재 사용자 범위(`installMode: "currentUser"`), 설치 UI 언어 `["Korean", "English"]`로 빌드하며, `tauri.windows.conf.json`에 지정한 전용 ProgID `dev.mdviewer.desktop.Markdown`과 `"<exe>" "%1"` 열기 명령을 두 확장자에 등록한다. 설치 제거 시 전용 ProgID를 정리한다.
  - 앱별 파일 연결 이름은 Windows 설정 오버라이드에서 관리한다. 기본 앱 확정은 Windows 정책상 사용자가 "연결 프로그램 → 항상 사용"으로 직접 한다.

### 9.3 Windows WebView2와 오프라인 정책 (확정)

| 구분 | 결정 |
|---|---|
| **오프라인 실행** | **보장한다.** 모든 UI 자원을 내장해 오프라인에서도 문서를 읽고 편집할 수 있다. 원격 이미지, 글꼴 내려받기, 업데이트 조회 및 다운로드에는 네트워크가 필요하다. |
| **오프라인 최초 설치** | WebView2가 없는 PC에는 별도 변형이 필요하다. 기본 설치기는 `"bundle":{"windows":{"webviewInstallMode":{"type":"embedBootstrapper"}}}`(약 +1.8MB, Tauri 기본값 `downloadBootstrapper`를 명시적으로 바꿈). Windows 11과 대부분의 Windows 10에는 WebView2가 이미 있어 추가 다운로드가 없다. 없을 때만 설치 중에 인터넷이 필요하다 |
| **폐쇄망 배포가 필요할 때** | 별도 빌드 변형 `{"type":"offlineInstaller"}`를 같은 소스에서 생성한다 |
| 데이터 폴더 | WebView2 사용자 데이터는 Tauri 기본값(사용자별 앱 데이터)을 쓴다. 일반 사용자 계정의 첫 실행을 검증한다 |

### 9.4 서명·공증·업데이트
- **macOS**: Developer ID 서명, 공증, 스테이플 → 깨끗한 Mac에서 첫 실행을 확인한다(P07). 인증서가 없는 개인용·프리릴리스 빌드는 번들 전체를 임시(ad-hoc) 서명한다(`bundle.macOS.signingIdentity: "-"`). 서명을 생략한 번들은 내려받으면 "손상됨"으로 차단되므로 배포하지 않는다.
- **Windows**: Authenticode 서명(P07). 서명하지 않으면 SmartScreen 경고가 뜬다는 점을 배포 안내에 적는다.
- **앱 내 설치**: 업데이트 공개 키가 포함된 Windows·macOS 빌드는 Glide의 고정 GitHub 릴리스 매니페스트를 조회한다. 설치 가능한 상위 버전만 창 우측 하단에 안내한다. **지금 업데이트**를 누르면 진행률을 표시하고 서명을 검증한다. 설치 직전 미저장 문서 확인과 탭 세션 저장을 거친다. 취소하면 앱에 남고 받은 파일을 다시 사용할 수 있다. 설치 후 다시 열린 앱의 버전이 설치 대상과 일치할 때 **업데이트 완료**를 한 번 표시한다.
- **설치 파일 자동 다운로드**: 업데이트 공개 키가 없는 Windows·macOS 빌드는 Glide 공개 GitHub 릴리스에서 현재 OS·아키텍처에 맞는 상위 버전의 설치 파일을 찾는다. 프리릴리스도 포함한다. 파일 크기와 GitHub의 SHA-256을 확인하고, OS의 인터넷 다운로드 표시를 붙인 뒤 다운로드 폴더에 저장한다. 받은 파일을 실행하지 않는다. 같은 파일이 이미 있으면 검증해 재사용하고, 다른 내용의 파일을 덮어쓰지 않는다. 앱 우측 하단에 진행률을 표시하고, 저장이 끝나면 **다운로드 완료**와 **다운로드 폴더 열기**를 표시한다. 실패하면 **다시 시도**할 수 있다.
- **공개 설치 파일 이름**: Windows x64는 `Glide-<버전>.exe`, Apple Silicon은 `Glide-<버전>.dmg`를 우선한다. 같은 릴리스의 이전 Tauri 이름도 지원한다. 기존 Windows 설치본이 자동 다운로드할 수 있도록 배포 대상에 해당 설치본이 포함된 릴리스에는 `Glide_<버전>_x64-setup.exe`를 호환용으로 함께 올린다.
- **업데이트 알림 시안**: 디자인 프로토타입 `/preview?update=demo`에서 창 우측 하단, 상태 표시줄 위에 새 버전과 자동 재실행 안내를 표시한다. **지금 업데이트**를 누르면 다운로드 진행률, 설치 중, 업데이트 완료를 순서대로 시연한다. **나중에**로 숨긴 알림은 설정의 **업데이트 확인**으로 다시 띄운다. 모든 단계는 화면 시연용이다.
- **업데이트 확인 주기**: 마지막 조회 성공 시각을 저장한다. 성공 기록이 없거나 마지막 성공 후 7일이 지나면 앱이 실행 중이고 온라인일 때 백그라운드에서 확인한다. 오프라인 중 확인 시각이 지났으면 연결이 복구될 때 확인한다. 백그라운드 조회에 실패하면 다음 온라인 전환·앱 시작 또는 24시간 뒤 다시 확인한다. 설정에서 언제든 수동으로 확인할 수 있다. **나중에**는 현재 실행에서 해당 버전의 알림을 숨긴다.

---

## 10. 구현 단계와 완료 기준

MVP는 P01~P08이다. P09~P11의 수용 기준은 [§14.9](#149-완료-기준)에 있다. 시험 절차는 [개발 검증 절차](docs/VALIDATION.md#수용-시험), 플랫폼별 결과는 [인계 문서](docs/HANDOFF.md#구현-및-검증-상태)에 기록한다.

| 단계 | 완료 기준 (macOS·Windows) |
|---|---|
| **P01 앱 셸** | ① 정상 첫 화면·IPC 성공, 정상 화면의 CSP 위반 0건 ② 문서 내 `<script>`·`on*`·`javascript:` 링크 미실행 ③ 정상 이미지 로드 + 루트 밖(인코딩된 `..`, 심볼릭 링크)·잘못된 grant·비이미지 요청 거부 ④ 등록했지만 허용하지 않은 명령 거부, 위조 요청 ID 거부, 링크로 루트 밖 문서 열기 거부 ⑤ `window.open`·최상위 `mdlocal`·같은 호스트 비진입 경로(`/app.js` 등)·다른 포트 탐색 차단 ⑥ `.md`·`.markdown` 한글·공백 경로 콜드·웜 스타트, 웜 스타트는 기존 창이 정확히 한 번 받음 |
| **P02 뷰어 코어** | ① 보던 문단 앞에 20줄 삽입·보던 블록 삭제·원자적 교체(rename)·삭제 후 100ms 재생성·타 디렉터리 rename·삭제 후 같은 바이트 재생성(Missing 해제)·2분 연속 쓰기 각각에서 앵커 블록 유지, 연속 쓰기 종료 후 1초 안에 최종본 수렴 ② frontmatter 문서에서 섹션 줄 번호가 원본과 일치 ③ CP949·UTF-8 BOM·CRLF 파일 정상 표시 ④ 인쇄·PDF에서 UI 숨김·흰 배경 |
| **P03 편집** | ① 무편집 왕복 저장 시 원본 바이트 동일(UTF-8, BOM, CRLF, CP949) ② CP949 표현 불가 문자 저장 시 쓰지 않고 선택지 표시 ③ 저장 중 추가 입력 → 먼저 요청한 저장이 성공해도 추가 변경은 미저장으로 표시 ④ A 저장 직후 B 전환 → A 응답이 B에 영향 없음 ⑤ 3·5단계 외부 쓰기 충돌 감지·편집본·디스크본 보존(교체 직전 수 ms는 §6.1.2 잔여 위험) ⑥ 저장 실패(읽기 전용·잠김) 시 편집본 유지 + 복구 사본 생성(목록·오류에 전체 경로 미노출) ⑦ 붙여넣기 연속 2회 파일명 충돌 없음 ⑧ 충돌 후 "내 변경 유지" 시 텍스트가 같고 형식(BOM·인코딩·개행)만 달라도 세션 형식으로 실제 디스크 교체·상태 바 일치 ⑨ `Dirty` 문서 삭제→재생성 시 `Missing` 배너 해제·충돌 해결·저장 가능 |
| **P04 렌더링 확장** | ① 오류 Mermaid 5개 혼재 문서에서 정상 다이어그램 모두 렌더링 ② 줌 후 저장 SVG/PNG가 원본 기준으로 잘리지 않음 ③ 1MB·다이어그램 30개 문서에서 캐시 30/30 적중, JS 수신부터 UI 반영까지 `domMs < 500ms`, 파일 쓰기 종료부터 UI 반영까지 `wallMs < 1000ms`, 편집기 입력(dispatch→rAF) `p95 < 50ms`. 디바운스를 뺀 종단 간 시간은 500ms 미만을 목표로 별도 기록 ④ 작성 중 오류 깜빡임 없음 ⑤ 5개 내장 라이브러리 동시 실행 시 CSP 위반 0건 |
| **P05 읽기 화면 보강** | ① `.claude/`·`.github/`·`.cursor/` 기본 표시·토글·`.git/` 항상 제외·숨김 폴더 열린 문서 외부 변경 반영, 새 루트 초기 스캔 중 1회 외부 변경 미유실 ② 하위 폴더 문서에서 복사한 `/경로#h-slug` 앵커 링크를 다른 하위 폴더 문서에서 눌러 해당 제목으로 스크롤·도착 강조, 편집 미리보기에서 줄 추가 후 섹션 원문 복사 일치 ③ `--root <dir>` 단독/파일/루트 밖 거부(§8.2 표) ④ 목차·앵커 사용자 이동 도착 강조·현재 제목 표시(한글 포함, §5.3 비충돌) ⑤ Mermaid `Ctrl/Cmd+휠` 확대 분리, 정상 렌더 상태에서 KaTeX·Mermaid 원문은 요청 시에만(오류·작성 중 예외) ⑥ 본문 폭 4단계(640/780/1080/1360px) 화면·인쇄(`min(var(--doc-max-w), 100%)`) 공용 및 설정 유지 ⑦ `ui/app.css` `:root` 밖 하드코딩 색 0건, 라이트·다크 셸/문서 층 분리 ⑧ 아이콘 버튼 누름 영역 24×24 이상·`aria-label`·SVG만, 숨은·주요 동작의 메뉴/단축키 경로, `Cmd/Ctrl+Shift+\` 편집기 포커스 1회 동작 |
| **P06 ERD** | 기대값 표(§4.7): ① 일반 NOT NULL FK → `\|\|..o{` ② 일반 nullable FK → `\|o..o{` ③ NOT NULL UNIQUE 비식별 FK → `\|\|..o\|`, nullable UNIQUE 비식별 FK → `\|o..o\|`, 자식 PK 구성 식별 FK → `--`(예: PG/MySQL `\|\|--o\|`, SQLite 일반 `INT PK` `\|o--o\|`, SQLite `INTEGER PK`·`WITHOUT ROWID`·`STRICT` `\|\|--o\|`) ④ 복합 FK 1관계 및 복합 FK 진부분집합 UNIQUE(`o\|`) ⑤ 자기참조 ⑥ 두 테이블 사이 FK 2개 ⑦ 한글·인용 식별자·쉼표 SQL 타입(`NUMERIC(12, 2)`) ⑧ 미지원 구문 표시·정상 문장 보존·방언 자동 추정 ⑨ 모호 매핑 시 강조만 꺼짐, 원본 `erDiagram` 열 미지정 시 상세 안내 |
| **P07 편의·배포** | ① 네트워크 차단·빈 캐시에서 내장 기능(Mermaid, KaTeX 폰트, highlight.js, CM6) 각각 동작 ② 빠른 열기(`Cmd/Ctrl+K`), 전체 검색(요청 교체·취소 후 이전 `reqId` 결과 0건, 루트 전환 시 인덱스 폐기), 히스토리(뒤로/앞으로, 편집기 `Cmd+[`/`]` 비충돌), 세션 복원(명시 열기 우선), 복수 파일 열기 대기 목록, 상태 바 보강 ③ 뷰어 미니맵과 편집기 동작 확인(§1.2·§3.3) ④ Windows 두 번째 실행 기존 창 열기·미저장 확인(P01 단일 인스턴스 배포본 회귀) ⑤ 설치·제거 후 파일 연결 정리(설정·문서 확인, 실기는 Windows) ⑥ 실행 파일·설치기 크기 실측 기록 ⑦ 서명·공증 설정·안내 문서화(실제 서명·깨끗한 Mac 첫 실행은 인증서 확보 후) |
| **P08 문서 연결·내보내기** | ① 1,000문서·100MB에서 인덱스 초기 구축 < 10초, 변경 반영 < 1초, 검색·구축 중 UI 이벤트 최대 간격 < 250ms, 취소 후 결과 추가 0건 ② 시험 문서 집합의 깨진 파일·깨진 앵커(`#h-…`)·루트 밖 링크·백링크·이름 변경 기대 목록 일치 ③ Git 변경 표시(§5.5): 작업 트리 파일 대비 `HEAD`(시스템 `git` CLI, 셸 금지·고정 인자·루트 검증·시간/출력 제한), 기본 꺼짐 상태에서 하단 상태바 토글로 켜며 색 점 범례·이전/다음 변경 이동을 제공, 본문 왼쪽 여백에 추가·수정 세로선(호버 툴팁·은은한 배경, 외부 변경선과 유형별 색상 공유 및 위치 분리)과 삭제 빨간 점선·줄 수 캡슐 표시, 비저장소/`git` 미설치 시 조용히 숨김, 미추적 파일 "새 파일", 대용량(>2MB)·바이너리 생략 ④ 단일 HTML 내보내기: 앱 종료·오프라인 단독 열기에서 로컬 이미지(data URI)·Mermaid(정화 SVG)·KaTeX(렌더 HTML+CSS/woff2 폰트)·라이트 기본 테마 표시, `<script>`·`mdlocal`·grant·절대 경로 미포함 |

P04의 편집기 입력 지연은 시험 창이 전면에 있는 동안 10회 측정한다. 비활성 구간에 걸친 표본은 다시 측정한다.

**검색 인덱스 소유**: P07 전체 검색에서 경량 역색인(단어 → 문서·줄)을 도입하고, P08의 백링크와 깨진 링크 검사가 이를 재사용한다. 인덱스는 메모리에 두고, 감시 이벤트로 증분 갱신하며 루트 전환 시 즉시 폐기한다. 같은 루트·세대·숨김 설정의 초기 구축을 공유하고 구축 중 받은 변경 경로를 게시 전에 반영한다. 증분 갱신은 디스크를 읽는 시점부터 색인에 반영할 때까지 서로 직렬화한다. 디스크를 읽는 동안 검색·백링크 조회에는 읽기 락을 허용하며, 그 사이 색인이 교체되면 이전 갱신 결과를 버린다.

- 초기 구축과 모든 증분 갱신은 파일을 읽거나 하위 폴더를 순회하기 전에 정규 경로를 확인한다. 트리의 링크 비추적 정책을 검색 색인에도 적용한다.
- 본문·경로·제목·링크·토큰의 추정 할당량 기준 색인 예산은 256MiB다. 구축과 증분 갱신에 같은 예산을 적용하고, 삭제·교체에서 제거된 항목의 용량을 반환한다. 증분 갱신의 임시 파싱 결과와 문서별 링크 확장에도 상한을 적용한다. 한도로 생략된 범위는 색인을 다시 구축하기 전까지 일부 결과로 안내한다.

---

## 11. 확정 사항 요약 (범위 색인)

| 구분 | 범위 (상세 규칙) |
|---|---|
| **필수 (P01~P06)** | 셸·보안(§2.4~§2.6), 뷰어·트리·숨김 폴더(§3.2), 렌더링·수식·Mermaid·코드·표·ERD(§4), AI 작성 중·스크롤 앵커·섹션 도구·Diff 하이라이트(§5), 저장·감시·인코딩·링크·폭/테마/인쇄(§6) |
| **편의·배포 (P07)** | 빠른 열기·전체 검색+역색인(§3.4, §10), 복수 열기 대기 목록·세션·히스토리·상태 바(§8), 단일 인스턴스·아이콘·파일 연결·서명/공증·설치기(§9), 뷰어 미니맵과 편집기 구성(§1.2·§3.3) |
| **문서 연결·내보내기 (P08)** | 깨진 링크 검사, 백링크, Git 변경 표시, 단일 HTML 내보내기(§10 P08) |
| **에이전트 문서 도구 (P09)** | 변경 기록·Diff·복원, 읽기 모드 체크박스, 외부 편집기(§14.1–§14.3) |
| **플로차트 도구 (P10)** | 노드·경로 탐색과 강조, 구조 점검, 방향 전환, 원문 이동(§14.4) |
| **문서 탭 (P11)** | 편집 상태, 배경 감시, 세션 복원(§14.5) |
| **범위 축소** | 뷰어 미니맵은 렌더링된 본문의 줄과 블록 윤곽(대형 문서는 간이), 편집기는 CM6 단일, SVG는 텍스트 복사, ERD GUI 편집·DB 접속·DBML 제외, Linux 비공식, 오프라인 최초 설치는 별도 변형 |

---

## 13. 남은 검증

플랫폼별 재시험과 실기 항목은 [인계 문서](docs/HANDOFF.md#남은-수용실기-검증)에 모아 둔다. 배포 기준은 [배포 안내](docs/RELEASE.md#버전-번호)를 따른다.

---

## 14. MVP 이후 개발

P09~P11은 구현돼 있다. §14.1~§14.7은 기능 규격, §14.8~§14.9는 실기와 수용 기준이다. §14.10~§14.16은 후속 기능의 규격이며, 착수 순서는 [로드맵](docs/ROADMAP.md#후속-개발)에 있다.

### 14.0 단계

P09는 에이전트 문서 도구(§14.1~§14.3), P10은 플로차트 도구(§14.4), P11은 문서 탭(§14.5)이다.

### 14.1 외부 변경 타임라인 (P09)
§5.5는 직전 변경 하나만 보여 준다. 에이전트가 여러 번에 걸쳐 고친 순서와 내용을 되짚을 수 있게, 문서 세션마다 변경 기록을 메모리에 쌓는다.

**기록 (Rust, `DocSession.timeline`)**
- 항목: `{seq, at, source, diskHash, text, added, removed}`. `source`는 `open`(처음 연 상태) / `external`(외부 변경) / `self`(앱 저장, 코드 언어 변경과 체크박스 토글 포함).
- 외부 변경은 §6.2 재검사로 **확정된 바이트**만 기록한다. 자기 저장으로 식별된 이벤트는 `external`로 다시 기록하지 않는다.
- **작성 묶음**: 마지막 항목이 `external`이고, §5.2 `active=true`이거나 **직전 외부 변경 확정 후 5초 이내**면 새 항목을 만들지 않고 그 항목을 최신 바이트로 덮어쓴다. 덮어쓸 때 `added`/`removed`는 그 앞 항목 기준으로 다시 계산한다. 사이에 `self` 항목이 끼면 새 항목을 만든다(시간순 유지). §5.2 `active`는 3번째 쓰기부터 켜지므로 `active`만으로는 스트리밍 한 번이 두 항목으로 나뉜다.
- 충돌(§6.1.3)이 나면 디스크본도 `external` 항목으로 기록한다.
- **한도**: 문서당 50개 또는 원문 합계 20MB 중 먼저 닿는 쪽. 넘으면 오래된 항목부터 지운다. `open` 항목은 되도록 남기되 **최신 항목 1개는 항상 남기며**, `open` + 최신이 20MB를 넘으면 `open`도 지운다. 10MB 넘는 문서는 타임라인을 끈다.
- **보관 범위**: 메모리에만 둔다. 디스크에 쓰지 않으며 문서를 닫거나 루트를 전환하면 버린다. 버전 관리 도구를 대신하지 않는다(§0 비목표).

**UI**
- 변경 기록 대화상자: 항목마다 시각, 출처 배지(열기/외부/내 저장), `+추가 −삭제` 줄 수.
- 항목을 고르면 바로 앞 항목과의 Diff, 두 항목을 고르면 그 둘의 Diff를 읽기 전용으로 보여 준다. Diff는 Rust `similar` 통합 Diff(§6.1.3과 같은 공통 함수, 머리글은 인자)이며 JS는 `textContent`로만 넣는다.
- **"이 시점으로 되돌리기"**: 디스크에 직접 쓰지 않는다. 편집 모드로 들어가 CM6 **단일 트랜잭션**으로 문서 전체를 바꿔 `Cmd/Ctrl+Z`로 되돌릴 수 있게 하고, 문서가 `Dirty`면 먼저 확인한다. 저장은 §6.1.1을 거친다. 작성 중·`ReadOnly`에서는 비활성. `Missing`이면 "다른 이름으로 저장"으로만 되돌린다.

### 14.2 읽기 모드 체크박스 토글 (P09)
AI가 쓴 계획 문서의 작업 항목(`- [ ]`)을 편집 모드로 들어가지 않고 체크한다.

- 렌더링 결과의 체크박스는 `disabled`로 유지한다(§2.6.4). 렌더링 출력에 `task-list-item` 클래스는 없으므로, JS는 `li` 직계(느슨한 목록은 `li > p` 직계) `input[type=checkbox]`를 찾아 클릭을 가로챈다. 키보드 조작을 위해 `role="checkbox"`·`tabindex="0"`·`Space` 토글을 붙인다(§14.8 #2). 응답을 받은 뒤에만 표시를 바꾼다.
- **허용 조건**: 읽기 모드, `Clean`, 작성 중 아님, `ReadOnly` 아님, **개행이 `Mixed`가 아님**(혼합 개행은 저장 시 `MixedEol` 확인이 필요해 1바이트 교체를 보장할 수 없음). 조건이 안 맞으면 비활성 표시와 이유 툴팁.
- 토글 요청이 끝날 때까지 다른 체크박스 클릭을 막는다(연속 클릭의 `baseHash` 충돌 방지).
- **Rust** `toggle_task{docId, line, col, expected, baseHash}`:
  1. 문서 `gate` 안에서 허용 조건을 **다시 확인**한다.
  2. `(line, col)`은 해당 `li`의 `data-sourcepos` 시작 위치(frontmatter 포함 절대 줄 번호)다. 같은 줄에 목록 마커가 여러 개인 경우(`- - [ ]`, `- > - [ ]`)를 구분하기 위해 열까지 쓴다. 그 위치부터 작업 항목 패턴(`([-+*]|\d+[.)])\s+\[( |x|X)\](\s|$)`)이 맞고 현재 상태가 `expected`와 같은지 확인한다. 다르면 쓰지 않고 `TaskMismatch`.
  3. 원문의 해당 **1바이트만** 바꾼다(`' '`↔`'x'`, `X`는 `' '`로). 나머지 바이트와 말미 개행은 그대로다.
  4. §6.1.1 저장 절차를 그대로 거친다. 충돌이면 `ConflictDisk`를 반환하고 파일은 바뀌지 않으며, **복구 사본은 만들지 않는다**(편집본이 없으므로).
  5. 성공하면 `Saved` + `html` + **`text`·`version`·`textInfo`**를 돌려준다. JS는 문서 원문·기준본과, 마운트돼 있는 CM6 인스턴스를 함께 갱신하고 스크롤 앵커(§5.3)를 유지한다.
- 바꾼 직후 토스트의 "되돌리기"는 같은 명령을 반대 방향으로 한 번 더 호출한다.

### 14.3 외부 편집기로 해당 줄 열기 (P09)
보고 있는 위치를 개발자의 편집기에서 같은 줄로 연다. 외부에서 고친 내용은 감시(§6.2)로 다시 들어온다.

- **편집기 목록**(사용자가 임의 명령·URL 템플릿을 입력할 수 없음):

  | `editor` | 여는 방식 |
  |---|---|
  | `vscode` | `vscode://file/<경로>:<줄>:1` |
  | `cursor` | `cursor://file/<경로>:<줄>:1` |
  | `zed` | `zed://file/<경로>:<줄>` (§14.8 #1) |
  | `system` | URL이 아니라 OS 기본 앱으로 파일 열기(`open_path`, 줄 지정 없음) |

  선택은 기기별로 저장하고 기본값은 `system`이다.
- **줄**: 빈 문서와 미리보기 앵커가 없는 화면은 첫 줄을 기준으로 한다. 읽기 모드는 화면 최상단 블록의 `sourcepos` 시작 줄(§5.3 앵커), 편집 모드는 커서 줄. 섹션 메뉴(§5.4)에도 "편집기에서 열기".
- **명령** `open_in_editor{docId, line, editor}`: `editor`는 Rust enum(목록 밖 값은 역직렬화 단계에서 거부). JS는 경로를 넘기지 않는다. Rust는
  1. 세션 경로를 §2.6.3 정책과 Markdown 확장자로 다시 확인한다(`Missing`이면 거부).
  2. Windows `\\?\` 접두사를 제거한다(§14.6 경로 정규화). UNC 경로는 `system`만 허용한다.
  3. 드라이브 문자(`C:`)를 뺀 **각 경로 구성요소**를 퍼센트 인코딩한다(`:`·`#`·`?`·`%`·공백 포함 — 파일명의 `:`가 `<경로>:<줄>` 해석을 깨지 않게).
  4. 줄은 `1..=lineCount`로 제한한다.
  5. Rust 쪽 opener로 연다. JS용 `opener` 허용 스킴(§2.6.1)은 늘리지 않는다.
  6. 실패하면 OS 오류 원문(경로 포함 가능)을 버리고 "편집기를 열 수 없습니다. 설치 여부를 확인하세요"만 돌려준다.
- 문서가 `Dirty`이면 "저장하지 않은 변경은 외부 편집기에 보이지 않습니다" → 저장 후 열기 / 그냥 열기 / 취소.
- 단축키 `Cmd/Ctrl+Shift+E`. 지금의 모드 전환(`Cmd/Ctrl+E`) 처리가 Shift를 구분하도록 함께 고친다.

### 14.4 플로차트 도구 (P10)
AI 설계 문서의 처리 흐름·상태 전이 플로차트를 따라가고 점검한다. ERD 도구(§4.7)와 같은 방식이다.

- **입력**: ` ```mermaid ` 블록 중 첫 유효 줄(앞선 주석·`%%{init}%%` 제외)이 `flowchart` 또는 `graph`로 시작하는 것.
- **모델 (JS, 표시 전용)**: Rust 파서를 만들지 않는다. Mermaid 파싱 결과를 `diagram.js`의 Mermaid 버전별 어댑터에서 읽는다(별도 파서는 Mermaid 문법과 어긋날 위험).
  ```
  FlowNode  { id, label, shape, subgraph? }
  FlowEdge  { id, from, to, label?, kind(실선/점선/굵은 선) }
  FlowGroup { id, title, nodes: [id] }
  ```
  - 문서에서 나온 값은 `textContent`로만. 원문 `click` 지시는 `securityLevel: 'strict'`로 동작하지 않는다.
  - 어댑터가 실패하거나 SVG 대응이 모호하면 **도구만 끄고** 그림은 그대로 둔다.
  - 한 문서의 플로차트·ERD 여러 개는 블록마다 모델을 따로 만들고, 파싱 상태·SVG ID가 섞이지 않는지 시험한다(§14.8 #3).
  - **서브그래프에 연결된 간선**(`A --> SG1`): 탐색 그래프에만 서브그래프마다 가상 노드 `SG1_in`·`SG1_out`과 `SG1_in → 내부 노드`, `내부 노드 → SG1_out` 간선을 더한다. 내부 노드의 시작·고립 오판과 가짜 순환이 없고, 간선은 노드당 2개만 는다. 가상 노드는 화면·점검 결과에 보이지 않는다.
- **도구**
  - 노드 검색·이동(레이블·ID, svg-pan-zoom으로 가운데).
  - **흐름 강조**: 한 노드를 고르면 상류(도달하는 노드)·하류(도달되는 노드)를 다른 색으로. 두 노드를 S, T 순서로 고르면 `reachableFrom(S) ∩ canReach(T)`(O(V+E))의 노드·간선을 강조한다. 모든 단순 경로를 나열하지 않는다. 비면 "경로 없음"과 반대 방향 경로 유무를 알린다.
  - **구조 점검**: 노드·간선 수, 시작·끝·고립 노드, 순환(Tarjan SCC), 레이블 없는 분기(마름모에서 나가는 레이블 없는 간선). 경고만 하며 문서를 바꾸지 않는다.
  - **방향 바꿔 보기**: 세로(`TD`/`TB`/`BT`)↔가로(`LR`/`RL`). 첫 유효 줄의 방향만 바꾼 **사본**으로 다시 그리고, 방향이 생략됐으면 `TD`로 보고 `LR`을 덧붙인다. 파일은 바꾸지 않으며 캐시 키에 방향을 넣는다.
  - **원문 위치로 가기**: 노드 ID가 처음 나오는 줄(frontmatter 포함 절대 줄 번호)로 편집기 커서를 옮기거나 §14.3으로 연다. 첫 등장 줄이라 정의 위치와 다를 수 있음을 툴팁에 적는다.
- **크기 한도**: Mermaid `maxEdges`·`maxTextSize` 기본값. 넘으면 §5.1 폴백.
- **범위 밖**: GUI 편집·드래그 배치, 서브그래프 접기, 다른 다이어그램 유형 전용 도구, 코드에서 자동 생성.

### 14.5 문서 탭 (P11)
같은 워크스페이스 안에서 계획서·설계서·ADR을 탭으로 오가며 읽거나 편집한다.

**범위**
- 탭은 **활성 워크스페이스 루트 안의 문서만** 담는다. 루트가 바뀌면 모든 탭을 닫는다(`Dirty`·`Conflict` 탭마다 저장/저장 안 함/취소, 하나라도 취소하면 전환 취소). 탭마다 루트를 두지 않는다(§2.6 단일 루트·grant·감시 유지). 불편은 **루트별 마지막 탭 목록을 세션에 기억**해 그 루트로 돌아오면 복원하는 방식으로 줄인다.
- 단일 창. 여러 창·탭 분할 보기는 범위 밖.
- 최대 20개. 넘으면 가장 오래 보지 않은 `Clean` 탭을 닫고, 모두 `Clean`이 아니면 열지 않고 알린다.
- 읽기/편집 모드는 **탭별**로 기억한다.

**여는 방식**
| 동작 | 결과 |
|---|---|
| 파일 트리 클릭 | 새 탭에서 열기. 이미 열린 파일이면 해당 탭 활성화 |
| 링크 클릭, 파일·문서 검색 | 현재 탭 교체. 현재 탭이 `Clean`이 아니면 새 탭(미저장 확인 없음) |
| `Cmd/Ctrl+클릭`, 가운데 클릭, "새 탭에서 열기" | 아직 열려 있지 않은 문서를 새 탭에서 연다 |
| 이미 열린 문서 | Rust가 정규 경로로 찾아 `{alreadyOpen: true, docId}` → 그 탭으로 이동(편집본 유지) |
| 루트 밖 문서 | `open_doc(requestId, allowRootSwitch=false)`가 요청 ID를 **소비하지 않고** `RootSwitchRequired` 반환 → JS가 탭별 확인 후 `allowRootSwitch=true`로 다시 호출(경로 비노출) |
| OS·드롭으로 여러 파일 | 같은 루트 안은 각각 탭(§8.1 열기 대기 목록 대체). 다른 루트의 파일만 대기 목록에 남김. 드롭 처리(`main.rs`)는 여러 Markdown 파일을 받음 |
| 에이전트가 새 문서를 만듦 | 기본은 아무것도 안 함. 설정 "새 문서 자동으로 열기"를 켜면 배경 탭. 한 번의 감시 묶음에 새 파일이 3개를 넘으면 건너뛰고, 사용자가 연 탭을 밀어내지 않음 |
| 다른 이름으로 저장 | 루트 안이면 현재 탭 세션 교체, 루트 밖이면 저장만 하고 현재 탭 유지 |

**배경 탭**
- Rust는 탭마다 `DocSession`을 유지하고, 감시(§6.2)는 `경로 → docId` 맵으로 해당 탭만 재검사한다. 재검사는 감시 콜백 스레드 밖에서 하며 **활성 탭을 먼저**, 배경 탭은 동시 4개 정도로 원문·해시·상태만 갱신한다(일괄 변경 때 감시가 멈추지 않게).
- 배경 탭의 `doc://external-change`는 `html`·`lineMap`·`changedRanges`를 `null`로 보낼 수 있다. 탭을 켤 때 **`activate_doc`**로 문서 상태를 받는다. 배경 변경을 반영할 때는 렌더링과 마지막으로 보던 원문 기준의 `lineMap`을 요청한다.
- 배경 탭이 `Dirty`·`Saving`이면 §2.7대로 `Conflict` 표시만 하고, 해결(§6.1.3)은 켤 때 묻는다.
- 배경 탭으로 돌아온 응답: `save_doc` 성공은 §2.7의 **현재 rev와 일치할 때만 `●` 해제** 규칙을 보존해 처리, 실패는 탭 배지 후 켤 때 표시. 이미지 붙여넣기 요청이 진행 중이면 대상 편집기에 결과를 적용한 뒤 탭을 전환한다.
- 렌더링 결과는 최근 활성 5개 탭만 메모리에 둔다. 배경 탭의 `EditorState`는 메모리에 보관한다. 5MB 넘는 문서는 보관 비용과 전환 시간을 실측한다. §14.1 타임라인은 전체 100MB 상한을 더 둔다. 오래된 이력부터 비우고, 최신 항목만으로도 상한을 초과하면 가장 오래된 탭의 기록을 비운다.
- "작성 중"(§5.2)은 문서별로 추적하며 배경 탭의 작성 중이 활성 탭 표시에 섞이지 않는다.

**탭 표시·편집기·닫기·복원**
- 문서를 열면 탭 줄을 상단 바 아래 문서 영역에 배치하고, 왼쪽 파일 트리는 상단 바 바로 아래에서 시작한다. 탭 이름은 `.md`를 뺀 문서 이름, 전체 이름은 창 제목과 트리에 표시한다. 탭 너비는 이름에 맞추되 최소·최대가 있고, 넘치면 먼저 줄이고 최소 아래에서만 스크롤한다.
- 문서가 하나여도 탭과 닫기 버튼을 표시한다. 탭이 하나뿐이면 활성 탭의 선택 음영을 빼고 굵은 이름과 닫기 버튼만 표시한다. 마우스를 올리거나 포커스하면 다른 탭과 같은 호버 배경을 쓴다. 탭이 둘 이상이면 활성 탭에 선택 음영을 표시한다. 폭이 부족하면 탭을 먼저 줄이고 긴 탭 이름을 말줄임 처리한다. 최소 너비로도 넘치면 탭 줄을 좌우로 스크롤한다. 가로 스크롤바와 좌우 이동 화살표는 숨기고, 오른쪽 **⌄ 열린 탭 목록**에서 보이지 않는 탭까지 선택할 수 있게 한다. 선택한 탭이 가려져 있으면 탭 줄을 자동으로 이동한다.
- 탭 아래의 우클릭 메뉴는 **문서 닫기**(탭이 하나일 때) 또는 **탭 닫기**, **다른 탭 닫기 / 왼쪽 탭 닫기 / 오른쪽 탭 닫기**, **모든 탭 닫기**의 세 묶음으로 표시한다. 닫을 대상이 없는 방향의 항목은 비활성화한다. 다른 탭이나 한쪽 탭을 닫을 때 활성 탭이 닫히면 메뉴를 연 탭으로 이동한다. 닫기를 완료하면 활성 탭에 포커스하며, 마지막 문서를 닫으면 빈 화면의 기본 동작에 포커스한다.
- 문서가 두 개 이상이면 탭 줄 오른쪽의 목록에서 열린 탭으로 전환한다. 일괄 닫기는 대상의 미저장 확인을 끝낸 뒤 닫는다.
- 프로토타입의 열린 탭 목록은 파일명 아래에 작업 폴더 기준 상위 경로를 표시한다. 작업 폴더 바로 아래의 파일은 한 줄로 표시하고, 미저장 표시와 활성 탭 체크는 오른쪽에 둔다.
- 활성 탭과 호버·포커스 중인 탭에 닫기 버튼을 표시한다. 탭에 마우스를 올리거나 포커스하면 이름과 닫기 버튼(`×`)을 포함한 탭 전체에 동일한 중립 호버 배경을 적용하고, 닫기 버튼 자체에 마우스를 올리면 활성·비활성 탭 모두에서 구분되는 중립 채움 배경과 전경색으로 강조한다. 열린 탭 목록 버튼도 같은 중립 셸 호버 톤을 유지한다. 탭을 휠 클릭 또는 탭에 포커스한 상태에서 Delete로 닫을 수도 있다. 미저장 확인과 활성 탭 선택은 기존 닫기 동작을 따른다.
- 탭을 드래그하면 옮겨질 위치를 표시하고, 탭 줄 안에서 놓으면 순서를 바꿔 세션에 저장한다. 드래그 중 활성 탭을 바꾸지 않으며, 탭 줄 밖에 놓거나 Esc를 누르면 취소한다.
- 탭 표시: 이름, `●`, 외부 변경됨, 충돌, 작성 중, `Missing`(취소선). 같은 이름은 상위 폴더 이름을 덧붙이고, 툴팁은 루트 기준 상대 경로만.
- CM6 인스턴스는 하나, 탭마다 `EditorState`(실행 취소 기록·선택·스크롤)를 보관해 바꿔 끼운다. 저장한 탭과 렌더링 캐시에서 빠진 탭도 열려 있는 동안 편집 상태를 보관한다.
- `Dirty`·`Conflict` 탭을 닫을 때만 확인한다. 닫은 탭은 최근 10개까지 다시 연다(저장 안 한 편집은 되살리지 않음).
- 세션(§8.2): 루트별 탭 목록·순서·활성 탭·탭별 스크롤 앵커. 명시적 열기 요청의 문서를 활성 탭으로 열고, 같은 루트의 세션 탭을 배경으로 복원한다. 요청 문서가 세션 루트 밖이면 탭은 복원하지 않는다. 없어진 파일은 탭을 만들지 않고 알린다.

**단축키**: `Cmd/Ctrl+W` 탭 닫기, `Cmd/Ctrl+Shift+T` 닫은 탭 다시 열기, `Ctrl+Tab`/`Ctrl+Shift+Tab` 다음/이전 탭(양쪽 OS 모두 Ctrl — §7 판정 규칙의 예외로 `ctrlKey && !metaKey`), `Cmd/Ctrl+1~8`/`9` N번째/마지막 탭. 마지막 탭을 닫으면 빈 화면이 표시된다. macOS `Cmd+W` 가속키는 §14.8 #4에서 실기 확인한다.

### 14.6 공통: IPC·경로 정책·선행 정리

명령과 이벤트의 계약은 [§2.5](#25-ipc-계약), 체크박스 저장과 외부 편집기 경로 검증은 [§2.6.3](#263-경로-정책)에 있다. IPC는 명령 매니페스트·핸들러·capability·미리보기에 등록한다.

- 통합 Diff는 `edit.rs`의 공통 함수를 사용하고 호출부에서 머리글을 정한다.
- `DocSession`은 문서별 `WritingTracker`와 타임라인을 보관한다.
- `paths.rs`는 검증된 Windows 경로의 확장 접두사를 정규화하고 UNC 경로 여부를 판정한다.

### 14.7 관련 현행 절

| 기능 | 관련 절 |
|---|---|
| 변경 기록 | 작성 상태(§5.2), 변경 하이라이트(§5.5), 저장 충돌(§6.1) |
| 체크박스·외부 편집기 | 경로 정책(§2.6.3), 섹션 도구(§5.4), 저장 실패(§6.1.2), 단축키(§7), 세션 설정(§8.2) |
| 플로차트 | Mermaid(§4.4), 섹션·원문 위치(§5.4) |
| 문서 탭 | IPC·문서 상태(§2.5·§2.7), 트리·모드(§3.2·§3.3), 감시·링크(§6.2·§6.4), 단축키·세션(§7·§8) |

### 14.8 남은 실측·확인

| # | 항목 | 절 |
|---|---|---|
| 1 | 외부 편집기 URL 실기: VS Code·Cursor의 한글·공백·콜론 경로와 Zed 지원 여부 | §14.3 |
| 2 | WebView2·WKWebView에서 읽기 모드 체크박스의 마우스·키보드 조작 | §14.2 |
| 3 | 고정 Mermaid 어댑터의 노드·간선 대응, 다중 블록 격리, 노드 200개 강조 응답 | §14.4 |
| 4 | macOS `Cmd+W` 가속키와 마지막 탭을 닫았을 때 빈 화면 표시 | §14.5 |
| 5 | 20탭 전환과 일괄 외부 변경, 5MB 초과 배경 편집 상태 보관 실측 | §14.5 |

### 14.9 완료 기준

| 단계 | 완료 기준 (macOS·Windows) |
|---|---|
| **P09** | ① 2분 연속 쓰기를 3회 나눠 하면 타임라인 `external` 항목이 정확히 3개 ② 5초 간격의 느린 쓰기 연속도 한 항목 ③ 임의 두 항목의 통합 Diff를 적용하면 from에서 to가 정확히 복원되고 추가·삭제 줄 수가 일치 ④ 되돌리기는 디스크를 쓰지 않고, `Cmd/Ctrl+Z`로 원래 편집본 복구 ⑤ 한도 초과 시 최신 항목 유지, 10MB 초과 문서는 타임라인 꺼짐 ⑥ 체크박스 토글 전후 파일 바이트 차이가 해당 1바이트뿐(UTF-8·BOM·CRLF·CP949) ⑦ 토글 저장의 3·5단계 시점 외부 쓰기 → `ConflictDisk`, 파일 불변, 복구 사본 없음 ⑧ `Dirty`·작성 중·`ReadOnly`·혼합 개행에서는 토글 불가, 위치·내용이 다르면 `TaskMismatch` ⑨ 토글 직후 편집 모드에 들어가도 `[x]` 유지, 연속 2회 클릭 안전, 연속 3회 토글이 "작성 중"을 켜지 않음 ⑩ 한글·공백·`:` 포함 경로가 VS Code에서 해당 줄로 열림 ⑪ 위조 `docId`·목록 밖 `editor` 거부, 편집기 미설치·`Missing`에서 오류에 경로 없음 |
| **P10** | 기대값 표로: ① 직선·분기·합류·순환·고립·서브그래프(서브그래프 간선 포함) 시험 문서의 시작/끝/고립/순환 판정 ② 노드 선택 시 상류·하류 집합 ③ 두 노드 경로 강조, 경로 없는 경우 안내 ④ 한글·특수문자 레이블이 `textContent`로만(원문 `click`·HTML 레이블 미실행) ⑤ 주석·`%%{init}%%` 선행, 방향 생략 블록의 방향 전환과 파일 바이트 불변 ⑥ frontmatter 있는 문서의 원문 줄 번호 ⑦ 한 문서 다중 블록 격리, 어댑터 실패 시 도구만 꺼짐 ⑧ 노드 200개에서 강조 반응 < 100ms |
| **P11** | ① `Dirty` 탭 A ↔ 탭 B 전환 시 확인 없이 편집본·실행 취소 기록 유지 ② 배경 `Clean` 탭의 외부 변경이 표시되고 켤 때 최종본·스크롤 앵커 일치 ③ 배경 `Dirty` 탭의 외부 변경 → `Conflict` 표시, 켤 때 해결, 편집본·디스크본 보존 ④ 탭 A의 늦은 저장 응답이 탭 B에 영향 없음 ⑤ 이미 열린 `Dirty` 문서를 다시 열면 그 탭으로 이동, 편집본 유지 ⑥ 루트 밖 열기 → 탭별 확인, 하나라도 취소하면 전환 취소, 요청 ID 재사용 가능 ⑦ 20개 모두 `Dirty`면 새 탭 거부 ⑧ 다른 이름으로 저장의 루트 안/밖 동작 ⑨ 배경 탭의 작성 중이 활성 탭에 간섭 없음 ⑩ 캐시 적중 탭 전환 < 150ms(20탭·각 1MB), 캐시 밖 탭 재렌더링 시간 측정·기록 ⑪ 재실행 시 루트별 탭 목록·순서·활성 탭·스크롤 앵커 복원 ⑫ 전체 타임라인 100MB 상한 정리 ⑬ `git checkout`으로 탭 문서 20개가 한꺼번에 바뀌어도 활성 탭이 1초 안에 갱신 |

### 14.10 그 밖의 후보 (단계 미배정, 착수 전 이 절에 먼저 상세화)
작성 완료 표시(창 제목·Dock 배지, 알림 플러그인 없음), `==하이라이트==`(comrak `extension.highlight`), 테마 CSS 파일 분리(내장 테마만, 사용자 CSS는 CSP 검토 후), 집중 모드, 슬라이드쇼, Word 내보내기, Homebrew cask·universal 빌드.

추가 기능 후보
- **버리기 전 백업**: "저장 안 함"·비정상 종료 시에도 편집본을 앱 데이터 폴더에 남기고 위치를 알림. 보관 기한 후 자동 정리. 복구 목록을 열기·Diff·폐기할 수 있게 하고, 목록·오류에 전체 경로를 넣지 않음(§6.1.2 보강).
- **프로그램이 바꾼 내용은 실행 취소 기록에 넣지 않음**: 외부 변경 반영, 충돌 후 다시 불러오기 등. §14.1 되돌리기(사용자 동작)는 예외로 기록에 넣음.
- **변경 하이라이트의 비교 기준 전환**: §5.5에서 직전 외부 변경 / Git HEAD를 선택한다. P08의 Git 조회와 차이 결과를 재사용한다(§10 P08 ③).
- **표준 입력 보기** `glide -`: 루트·grant 없는 읽기 전용 세션.
- **문서 전체를 긴 PNG로 내보내기**: 너무 길면 번호 매긴 여러 장.
- **한 줄 개행을 줄바꿈으로 보는 보기 전용 토글**(기본 꺼짐, CommonMark 우선).

**로컬 Git 탐색**은 P12 이후 후보로, 에이전트가 로컬 브랜치·워크트리에서 작성한 문서를 병합 전에 검토하는 흐름을 지원한다.
- **원칙**: P08 `git_doc_diff`와 같이 시스템 `git` CLI를 고정 인자·시간 제한으로 실행한다. 읽기 전용이며 `fetch`·`pull`·`checkout`·`commit` 등 저장소를 바꾸거나 네트워크를 쓰는 명령은 실행하지 않는다. `git`이 없거나 Git 저장소가 아니면 진입점을 숨긴다.
- **식별자**: 브랜치·커밋·워크트리는 Rust가 조회한 목록 항목에 불투명 ID를 붙여 전달하고, JS는 그 ID만 돌려준다. JS가 만든 리비전 문자열이나 경로는 받지 않는다(인자 주입·루트 밖 접근 방지, §2.6.3). 목록·오류에는 전체 경로를 넣지 않고 브랜치 이름과 루트 기준 상대 경로만 표시한다.
- **① 워크트리 전환**: `git worktree list --porcelain`의 항목을 브랜치 이름으로 보여 준다. 선택하면 해당 워크트리를 새 작업 폴더로 여는 기존 루트 전환(탭별 미저장 확인, `open_queue` 일회성 요청, §8.1)을 거친다. 같은 상대 경로의 문서가 있으면 그 문서를 활성화하고, 없으면 그 폴더의 저장된 탭 또는 빈 화면을 표시한다.
- **② 브랜치·커밋 시점 문서 보기**: 현재 문서의 로컬 브랜치 목록과 최근 커밋(`git log --follow`, 최대 50개)을 보여 준다. 선택하면 `git show <리비전>:<상대경로>` 결과를 **읽기 전용 탭**으로 연다. 탭에 브랜치 이름 또는 짧은 커밋 해시를 표시하고, 편집·저장·감시·체크박스 토글을 끈다. 렌더링은 기존 정화 경로(§2.6.4)를 그대로 쓰며, 그 시점과 다를 수 있는 로컬 이미지는 표시하지 않고 자리표시로 대신한다. 문서 크기 상한과 바이너리 판정은 P08 규칙을 재사용한다.
- **③ 비교 기준 확장**: 위 "변경 하이라이트의 비교 기준 전환"과 P13 좌우 비교(§14.14)의 비교 대상에 다른 브랜치·커밋을 추가한다.
- **범위 밖**: 원격 저장소(GitHub 등) API 연결, 클라우드 드라이브 직접 연결(§0 비목표). 클라우드 동기화 폴더는 로컬 폴더로 열며, iCloud 자리표시 파일·OneDrive 필요 시 다운로드 파일이 트리·감시·검색에서 오동작하지 않는지 별도로 확인한다.
- **수용 기준 초안**: ① 워크트리 2개 이상인 저장소에서 전환 시 같은 상대 경로 문서가 열리고 미저장 확인이 동작 ② 커밋 시점 탭이 해당 커밋 내용과 바이트 단위로 일치하고 편집·저장 경로가 차단됨 ③ 조작한 ID·리비전 문자열(`--output=…`, `../`)이 거부되고 루트 밖 파일 접근 0건 ④ `git` 미설치·비 Git 폴더에서 진입점이 숨겨지고 오류가 나지 않음 ⑤ 네트워크 요청·CSP 위반 0건.

### 14.11 UI 개선 반영 현황 및 남은 항목

앱의 창·패널·탭·설정 규격은 §3.1~§3.4, §6.5, §8.2, §14.5에 있다. [미리보기 절차](docs/VALIDATION.md#브라우저-미리보기)는 디자인 시안과 앱 UI의 실행 경로를 안내한다.

앱과 디자인 프로토타입(`/preview`)에 다음 동작을 적용한다.

- **모든 폴더 접기**는 작업 폴더 메뉴에서 실행한다. 하위 폴더까지 모두 접고 현재 문서와 탭은 유지한다. 펼쳐진 폴더가 없으면 메뉴 항목을 비활성화한다.
- **원문 자동 줄 바꿈**은 설정의 편집 항목에 둔다. 기본 켜짐이며 기기에 설정을 저장한다. 원문 단독과 분할 편집 모두에 적용하고, 끄면 긴 줄을 가로로 스크롤한다. 설정을 바꿔도 편집본과 실행 취소 기록을 유지한다.
- **원문 전체 복사**는 읽기·편집 공통 헤더의 문서 경로 줄 오른쪽에 독립 버튼으로 제공한다. 좁은 창에서는 경로를 줄이고 버튼 문구를 유지한다. 접힌 섹션과 미저장 편집분을 포함해 현재 문서의 Markdown 원문 전체를 클립보드에 복사한다. 문서가 없으면 헤더를 숨기고, 복사 결과는 상태 표시줄에 알린다.
- 복사 헤더는 현재 문서의 읽기 또는 원문 영역 상단에 둔다. 읽기와 분할 미리보기에서 스크롤해도 경로 줄을 표시한다. 읽기 스크롤 영역과 오른쪽 미니맵·목차는 상단 탭 바 바로 아래에서 시작한다.

### 14.12 문서 구조 마인드맵 (Markmap)

**상태** — P13 배정(미착수, 추가 스펙). 긴 설계서나 인계 문서의 제목 계층을 펼쳐 보고, 선택한 섹션으로 바로 이동할 수 있게 한다. 첫 버전은 활성 Markdown 문서의 H1~H4를 대상으로 한다. 목록 항목, `markmap` 코드 블록, 지도 편집·내보내기, 여러 문서 연결은 후속 범위다.

#### 14.12.1 진입과 탐색

- 읽기 및 분할 편집 화면의 목차 팝업에 **마인드맵으로 보기**를 둔다. 기존 목차가 열리는 조건(§3.3)을 따른다. 제목이 없는 문서, 원문 단독 화면, 문서를 열기 전에는 진입점이 숨겨진다.
- 실행하면 문서 위에 **문서 마인드맵** 대화상자를 연다. 처음에는 파일명을 루트로 표시하고, 루트 아래 두 깊이까지 펼쳐 화면에 맞춘다. 좁은 창에서는 대화상자가 가용 영역에 맞춰 줄어든다. 빈 공간을 끌어 이동하고 확대·축소·화면 맞춤 버튼으로 시야를 조절한다. 자식이 있는 노드의 접기·펼치기 버튼은 제목 이동과 구분한다.
- 제목 노드를 선택하면 대화상자를 닫고 기존 목차의 본문 이동 동작을 호출한다. 접힌 섹션을 펼치고 도착 제목을 잠시 강조하며, 목차의 현재 항목을 갱신한다(§3.3·§5.4). 합성 루트는 탐색 목적지 없이 파일명만 표시한다.
- 키보드로 열고 조작할 수 있어야 한다. `Tab`으로 대화상자 안의 도구와 가지 영역을 오가고, 가지에서는 위·아래 화살표로 보이는 항목을 순서대로 이동한다. 오른쪽 화살표로 가지를 펼치거나 첫 자식에, 왼쪽 화살표로 접거나 부모에 이동한다. `Enter`는 본문 이동, `Esc`는 닫기다. 닫기 버튼과 `Esc`로 닫으면 목차 버튼에, 본문 이동으로 닫으면 본문에 포커스를 둔다. 포커스 표시와 펼침 상태를 라이트·다크 테마 및 보조 기술에서 확인할 수 있어야 한다.

#### 14.12.2 트리 구성과 문서 갱신

- 현재 `#docBody`에서 목차와 같은 제목 목록을 문서 순서대로 얻는다. 제목 레벨, 섹션 도구 문구를 뺀 표시 텍스트, 본문 대상 식별을 공유한다. 본문에 생성된 frontmatter 제목도 목차에 표시되면 포함한다. 텍스트가 비어 있는 제목은 **제목 없음**으로 표시한다.
- 직전에 나온 상위 레벨 중 가장 가까운 제목을 부모로 삼는다. 해당 제목이 없으면 파일명 루트에 붙인다. 빠진 레벨은 빈 노드로 채우지 않는다. 이름이 같은 제목도 각각 별도 노드이며, 이동 대상은 표시 문구 대신 현재 본문에서 대응하는 제목으로 결정한다. 예를 들어 `H1 로그인 API → H3 인증 → H4 토큰 → H2 권한 → H2 권한` 순서라면 `인증`과 두 `권한`은 `로그인 API`의 자식이고, `토큰`은 `인증`의 자식이다.
- 마인드맵은 처음 열 때 라이브러리를 불러와 그린다. 열린 상태에서 외부 변경본 또는 최신 분할 미리보기가 본문에 적용되면 새 본문의 제목을 사용한다. 대상 연결은 새 DOM으로 갱신하고, 제목 텍스트·레벨·순서가 같으면 기존 화면과 접힘 상태를 유지한다. 제목 구조가 달라지면 초기 펼침 상태로 다시 화면에 맞춘다. 갱신 중에는 이전 DOM을 가리키는 제목 이동을 차단한다. 비동기 렌더링 결과는 시작할 때의 `docId`, 본문 갱신 번호, 대화상자가 여전히 유효할 때만 표시한다.
- 탭·작업 폴더를 전환하거나 문서를 닫거나 원문 단독 모드로 바뀌면 대화상자를 닫는다. 다음에 열면 당시 본문에서 다시 구성한다. 제목이 모두 사라지거나 지도를 그릴 수 없으면 대화상자에 안내와 닫기 버튼을 표시한다. 기존 목차는 본문에 제목이 있으면 계속 사용할 수 있다.

#### 14.12.3 렌더링과 자원

- Markmap은 구조화된 트리의 표시와 배치에 사용한다. 앱이 정화된 본문에서 제목 모델을 만들고, 노드 이름은 평문으로 전달해 `textContent`로 표시한다. 본문 원문이나 HTML, 제목 안 링크의 URL, 문서의 다른 렌더링 옵션은 Markmap에 전달하지 않는다. [Markmap 뷰 API](https://markmap.js.org/docs/packages/view)
- 제품 UI는 기존 §1.2·§2.6 정책을 적용한다. 착수 시 호환되는 배포본과 의존성을 고정하고 `ui/vendor/VENDOR.md`에 출처·버전·SHA-256·라이선스를 기록한다. 런타임 네트워크 요청, Node/npm, 추가 IPC·권한 없이 동작한다. 브라우저 미리보기는 실제 앱과 같은 화면 경로를 사용한다.

#### 14.12.4 수용 기준

| 항목 | 합격 기준 |
|---|---|
| 진입·계층 | 읽기·분할 편집에서만 진입 가능하다. 제목 요소가 없으면 진입점을 숨기고, 빈 제목 요소는 `제목 없음`으로 표시한다. H1 없이 시작하거나 레벨을 건너뛴 문서에서도 한글·중복·frontmatter 제목의 순서와 대상이 목차와 일치한다. |
| 본문 이동 | 포인터와 키보드로 동일한 제목 두 개를 각각 올바른 위치로 이동한다. 접힌 섹션이 열리고 도착 강조와 현재 목차 상태가 갱신된다. Esc로만 닫으면 본문 위치를 유지한다. |
| 창·조작 | 640px 창과 일반 창, 라이트·다크에서 접기·펼치기, 이동, 확대·축소, 화면 맞춤, 포커스 복귀가 동작한다. |
| 편집·외부 변경 | 열린 상태에서 제목 추가·삭제·순서 변경이 반영된다. 본문만 바꾸면 표시 상태가 유지된다. 탭 전환 직전에 시작한 렌더링이 다른 문서에 나타나지 않는다. |
| 오프라인·정화 | 네트워크 차단 상태에서 열기·탐색이 된다. 제목의 `<`, `>` 및 링크·이미지 문구는 제목 표시에만 쓰이며 실행·이동·추가 요청을 만들지 않는다. CSP 위반과 추가 IPC 호출은 0건이다. |
| 부하 | 제목 200개 문서에서 지도를 최초로 열기 전 모듈 로드와 지도 렌더링은 0회다. 지도를 열어 전체 노드에 접근하고 접기·펼치기와 본문 이동을 확인한다. 지도를 닫은 뒤 본문을 갱신해도 지도 렌더링이 추가되지 않는다. Windows·macOS 디버그 앱의 자체 보고서에 최초 표시 시간을 기록한다. |

### 14.13 AI 에이전트 협업 도구 (P12)

**상태** — P12 배정(`codex/p12-agent-tools`에 구현, `develop` 병합 전). AI 에이전트가 작성·수정 중인 문서를 읽고 검토하며 피드백을 되돌려 주는 흐름을 앱 안에서 완결한다. 모든 경로 노출은 루트 기준 상대 경로만 허용하며(`§2.6.3`), 원본 파일을 의도치 않게 수정하지 않는다.

#### 14.13.1 인라인 리뷰 메모 및 에이전트 프롬프트 복사

- **범위**: 읽기 모드에서 문단·제목·코드 블록·인용·표 등 블록 단위(`data-sourcepos`)에 수정 지시 메모를 달고, 여러 메모를 모아 AI 에이전트(Claude Code·Codex 등)에 바로 붙여넣을 수 있는 구조화 프롬프트로 복사한다.
- **원본 불변**: 메모는 원본 `.md` 파일에 쓰지 않고 세션 단위 메모리(선택적으로 워크스페이스 세션 메타데이터)로만 관리한다. 루트가 바뀌면 메모를 비운다.
- **위치 추적**: 외부 변경이 들어오면 기존 `lineMap`(§5.3)으로 메모가 가리키는 시작·끝 줄 번호를 자동 보정한다. 해당 블록이 삭제된 경우 "원본 블록 삭제됨" 상태로 표시하되 메모 텍스트는 보존한다.
- **프롬프트 출력 형식**: 루트 기준 상대 경로와 1-based 줄 범위(`상대경로:L시작-L끝`), 짧은 원문 발췌(과도하게 긴 블록은 상한으로 줄임), 사용자 지시를 항목별로 정리해 평문 복사한다. 절대 경로·`mdlocal` URL·grant 토큰은 포함하지 않는다.
- **수정 결과 확인**: 사용자가 복사한 프롬프트를 외부 에이전트에 전달한다. 에이전트가 파일을 저장하면 기존 변경 기록의 Diff(§14.1)에서 보고, 읽기 고정 중에는 대기 중인 변경의 **Diff**(§14.13.2)에서 확인한다.
- **보안·표시**: 메모 내용과 발췌 텍스트는 `textContent`로만 표시한다.

#### 14.13.2 읽기 고정 (Pause Live Reload)

- **동작**: 사용자가 문서 메뉴·상태 바·명령 팔레트에서 **읽기 고정**을 켜면, 활성 문서에 외부 변경이 발생해도 본문 DOM과 스크롤을 즉시 교체하지 않고 상태 바/배너에 `외부 변경 N건 대기 — 반영 / Diff`를 표시한다.
- **안전성 유지**: 읽기 고정 중에도 파일 감시, `diskHash` 추적, 타임라인 기록(§14.1), 편집 시 충돌 감지(§6.1.3)는 그대로 유지한다. 고정 해제 또는 **반영**을 누르면 최신 디스크본을 1회 렌더링하고 기존 스크롤 앵커(§5.3)를 복원한다.
- **탭 격리**: 읽기 고정 상태는 탭(`docId`)별로 유지한다.

#### 14.13.3 트리 최근 변경순 정렬 및 활동 표시

- **정렬 전환**: 좌측 파일 트리 상단에 **이름순 / 최근 변경순** 정렬 토글을 둔다. 기본값은 이름순이며 워크스페이스별로 기억한다.
- **활동 표시**: 감시자(§6.2)가 세션 중 외부 변경을 감지한 파일에 최근 변경 시각을 기록하고, 트리 항목에 은은한 활동 점(배지)을 표시한다. 사용자가 해당 파일을 열어 확인하면 활동 표시를 해제한다. `.git/`과 `.gitignore` 제외 정책(§3.2)은 그대로 따른다.

#### 14.13.4 체크리스트 진행률 및 다음 미완료 이동

- **진행률 표시**: 문서에 GFM 체크리스트 항목이 1개 이상 있으면 상태 바 또는 문서 상단 메타 영역에 `완료/전체`(예: `14/20`)를 표시한다.
- **빠른 이동**: 진행률 배지를 클릭하거나 단축키/명령 팔레트에서 **다음 미완료 항목**을 실행하면 현재 스크롤 위치 아래의 다음 `- [ ]` 항목으로 이동해 잠시 강조한다(끝에 도달하면 문서 첫 미완료 항목으로 순환).
- **연동**: 읽기 모드 체크박스 토글(§14.2)과 외부 변경 반영 시 진행률을 즉시 갱신한다.

#### 14.13.5 수용 기준 (P12)

| 항목 | 합격 기준 |
|---|---|
| 리뷰 메모 | ① 블록에 메모 2건을 달아 프롬프트 복사 시 `상대경로:L시작-L끝`·발췌·지시가 포함되고 절대 경로가 0건 ② 원본 `.md` 바이트 불변 ③ 외부에서 앞에 10줄 삽입 시 `lineMap`으로 줄 범위가 +10 보정 ④ 메모에 `<script>` 입력 시 `textContent`로만 표시(CSP 위반 0건) |
| 읽기 고정 | ① 고정 상태에서 외부 쓰기 3회 발생 시 본문 DOM 불변, 대기 건수 3건 표시 ② Diff 보기로 현재 고정본과 최신 디스크본 비교 가능 ③ 반영 클릭 시 최신본 렌더링·스크롤 앵커 유지 ④ 고정 상태에서 편집 저장 시 기존 충돌 감지 정상 동작 |
| 트리 정렬·활동 | ① 최근 변경순 전환 시 방금 외부 수정된 파일이 상단에 배치 ② 파일 열람 시 활동 표시 해제 ③ `.gitignore` 제외 파일은 트리에 노출되지 않음 |
| 체크리스트 | ① `3/5` 등 완료/전체 수가 정확히 계산 ② 읽기 모드 체크박스 토글 즉시 `4/5`로 갱신 ③ 다음 미완료 이동이 순차·순환 동작 |

### 14.14 탐색·비교·연결 시각화 (P13)

**상태** — P13 배정(미착수). [§14.12 문서 구조 마인드맵](#1412-문서-구조-마인드맵-markmap)과 함께 긴 기술 문서와 멀티 문서 워크스페이스의 탐색·비교 효율을 높인다.

#### 14.14.1 명령 팔레트 (`Cmd/Ctrl+Shift+P`)

- **진입·조작**: `Cmd/Ctrl+Shift+P`로 모달 명령 팔레트를 연다. 한글·영문 키워드와 초성/부분 일치로 앱 명령을 필터링하고, `↑`/`↓`·`Enter`·`Esc`로 실행·닫기 한다.
- **범위**: 앱 메뉴(§3.1)와 도구 모음의 모든 주요 동작(보기 모드·분할 편집, 테마·본문 폭 전환, 마인드맵, 읽기 고정, 타임라인·좌우 비교, 링크 그래프, 서식 있는 복사, 내보내기, 트리 정렬, 다음 미완료 체크리스트 등)을 단일 명령 레지스트리로 연결한다. 현재 문맥에서 실행할 수 없는 명령(예: 문서 미열람 시 편집 전환)은 비활성 표시 또는 제외한다.
- **단축키 비충돌**: 기존 빠른 열기(`Cmd/Ctrl+K`), 문서 내 찾기(`Cmd/Ctrl+F`)와 역할을 분리하고, 단축키 안내를 각 항목 오른쪽에 표시한다.

#### 14.14.2 좌우 비교 (Side-by-Side Diff)

- **비교 대상**: (1) 현재 문서 vs Git HEAD(P08 `git_doc_diff` 기반), (2) 변경 타임라인(§14.1)의 임의 두 시점 비교를 기존 통합 Diff 외에 **좌우 나란히 비교** 모드로 전환해 볼 수 있게 한다.
- **표시**: 좌(이전)·우(이후) 줄 번호와 추가·삭제·변경 줄 강조를 동기 스크롤로 표시하고, 다음/이전 변경점 이동(`F7`/`Shift+F7`)을 지원한다.
- **성능·안전**: 기존 `similar` 크레이트와 타임라인 100MB 상한·10MB 문서 제한(§14.1)을 공유하며, 모든 Diff 텍스트는 `textContent`로 렌더링한다.

#### 14.14.3 문서 간 링크 그래프

- **데이터 소스**: 별도 크롤러를 만들지 않고 P08의 워크스페이스 링크·백링크·깨진 링크 색인(`search.rs`)을 재사용한다. 1-hop 보기는 [§14.16 문서 연결 패널](#1416-문서-연결-패널-p08-확장)의 `get_backlinks`·`get_outgoing_links`를 그대로 쓰고, 그래프는 연결 패널 위쪽에 얹는다.
- **표시 범위**: 기본 보기는 **현재 활성 문서 중심 1-hop**(현재 문서가 가리키는 문서 + 현재 문서를 가리키는 백링크 + 깨진 링크 노드)으로 가볍게 시작하고, 필요 시 워크스페이스 전체 문서 그래프 토글을 제공한다.
- **조작**: 노드 호버로 상대 경로 표시, 클릭으로 해당 문서 탭 열기/전환(§14.5), 깨진 링크 노드는 구분 표시하되 클릭 시 오류/위치 안내만 한다. 줌·팬과 키보드 탐색을 지원한다.
- **오프라인·자원**: 외부 CDN 없이 내장 정적 코드(Canvas/SVG 경량 레이아웃 또는 `ui/vendor/` 고정 번들)로만 동작한다(§1.2).

#### 14.14.4 수용 기준 (P13)

| 항목 | 합격 기준 |
|---|---|
| 마인드맵 | [§14.12.4](#14124-수용-기준)의 전 항목 통과 |
| 명령 팔레트 | ① `Cmd/Ctrl+Shift+P` 열기·한글/영문 필터·`Enter` 실행·`Esc` 포커스 복귀 ② 문서 미열람 상태에서 문서 전용 명령 안전 차단 ③ `Cmd/Ctrl+K` 및 편집기 단축키 비충돌 |
| 좌우 비교 | ① Git HEAD 비교와 타임라인 두 시점 비교에서 좌·우 줄 번호와 변경 줄이 일치 ② 좌·우 스크롤 동기화 및 변경점 이동 ③ 비-Git 폴더에서는 Git HEAD 비교 비활성 안내 |
| 링크 그래프 | ① 현재 문서의 나가는 링크·백링크·깨진 링크가 연결 패널(§14.16) 결과와 일치 ② 노드 클릭 시 해당 문서 탭 전환(루트 밖 접근 거부 유지) ③ 네트워크 차단 상태에서 동작·CSP 위반 0건 |

### 14.15 서식 있는 복사 (P14)

**상태** — P14 배정(미착수). 기술 문서를 Slack·Notion·Google Docs·메일 등으로 공유할 때 Markdown 원문이 아닌 서식이 살아 있는 상태로 붙여넣기할 수 있게 한다.

#### 14.15.1 범위와 진입

- **진입 경로**: (1) 문서 메뉴·명령 팔레트의 **서식 있게 복사(문서 전체)**, (2) 섹션 제목 도구(§5.4)의 **섹션 서식 있게 복사**, (3) 읽기 모드에서 텍스트 선택 후 컨텍스트/단축 메뉴의 **서식 있게 복사**.
- **호환 대상**: 제목(H1~H6), 굵게/기울임/취소선, 목록·체크리스트, 표, 인용문, 인라인/블록 코드, 외부 링크(`http:`/`https:`), 알림 블록의 기본 서식을 유지한다.

#### 14.15.2 정화·보안·클립보드 형식

- **다중 MIME 기록**: 클립보드에 `text/html`(정화된 인라인 스타일 포함 HTML 조각)과 `text/plain`(가독성 있는 평문 폴백)을 함께 기록해, 서식 편집기와 평문 입력창 모두에서 자연스럽게 붙여넣기되도록 한다.
- **보안·프라이버시 정화**: 복사 직전 DOM 복제본에서 앱 전용 UI 요소(섹션 버튼, 복사 버튼, Diff/Git 여백 표시, `.heading-arrived` 등)를 모두 제거한다. 또한 **`mdlocal://` URL, grant 토큰, 로컬 절대 경로, `<script>`·이벤트 핸들러**를 완전히 제거하고, 로컬 이미지는 외부 붙여넣기 환경에서 깨지거나 경로가 새지 않도록 alt 텍스트 폴백(또는 향후 선택 옵션으로 인라인 처리 검토)으로 치환한다.
- **스타일 독립성**: 앱 CSS 변수(`var(--doc-*)`)에 의존하지 않고, 붙여넣기 대상 앱의 테마와 충돌하지 않는 최소한의 중립 인라인 스타일(표 테두리, 코드 배경, 인용 왼쪽 선 등)만 부여한다.

#### 14.15.3 수용 기준 (P14)

| 항목 | 합격 기준 |
|---|---|
| 복사 형식 | ① 문서 전체·특정 섹션 복사 시 `text/html`과 `text/plain`이 모두 클립보드에 기록 ② 제목·표·목록·코드 블록 구조가 HTML에 유지 |
| 정화·보안 | ① 복사된 HTML에 `mdlocal`, grant 토큰, 로컬 절대 경로, `<script>`, `on*` 속성, 앱 UI 버튼 마크업이 0건 ② `var(--` 미해결 CSS 변수 잔존 0건 |
| 오프라인·안정성 | ① 네트워크 차단 상태에서 동작 ② 대용량 문서 복사 시 UI 프리징 없이 완료 알림 또는 크기 초과 안내 표시 |

### 14.16 문서 연결 패널 (P08 확장)

**상태** — 미착수, P12 병합 다음에 착수한다. **앱 메뉴 → 이동 → 관련 링크**에서 여는 패널(P08)을 **연결 패널**로 넓혀, 현재 문서로 **들어오는 연결**과 현재 문서에서 **나가는 연결**을 한곳에서 보여 준다. 지금 패널에는 백링크와 워크스페이스 깨진 링크만 있어 연결의 한쪽만 보인다. 문서 간 링크 그래프(§14.14.3)는 이 절의 데이터와 IPC를 그대로 써서 나중에 얹는다.

#### 14.16.1 패널 구성

- **진입**: 앱 메뉴의 **이동 → 관련 링크** 항목과 팝오버(`#linksPane`)를 사용하고, 항목 이름을 "연결"로 바꾼다. 문서를 열지 않았으면 메뉴 항목을 비활성화한다.
- **구역 순서**: ① 들어오는 연결 ② 나가는 연결 ③ 워크스페이스 깨진 링크 검사. 구역 머리에 개수를 표시한다. ③은 현행 P08 검사(취소 가능)를 그대로 둔다.
- **들어오는 연결**: `get_backlinks` 결과를 **출처 문서 단위로 묶는다**. 항목은 출처 상대 경로와 등장 줄 목록(`L12 · L40`)이며, 문서 이름을 누르면 첫 줄, 줄 번호를 누르면 그 줄로 이동한다(현행 `openInRoot(..., {jumpLine})`).
- **나가는 연결**: `get_outgoing_links` 결과(§14.16.2)를 **대상 문서 단위로 묶는다**. 정렬은 문서 안에서 처음 등장한 순서다. 항목은 대상 상대 경로, 가리키는 앵커(`#h-…`)가 있으면 앵커 목록, 현재 문서 안의 등장 줄 목록이다.
  - 정상 대상: 문서 이름을 누르면 §6.4 링크 클릭 규칙(현재 탭 `Clean`이면 교체, 아니면 새 탭, `Cmd/Ctrl+클릭`·가운데 클릭은 새 탭, 이미 열린 대상은 전환)으로 연다. 앵커가 하나뿐이면 그 제목으로 스크롤·도착 강조한다.
  - 깨진 대상: ⚠ 표시와 사유(`파일 없음`·`앵커 없음`·`루트 밖`)를 붙인다. 누르면 문서를 열지 않고 **현재 문서의 해당 줄로 이동**한다. 루트 밖 대상은 경로를 해석해 보여 주지 않고 문서에 적힌 `rawHref`만 보인다.
- **제외**: 같은 문서 안 앵커(`#…`, 목차의 역할), 외부 URL(`http`·`https`·`mailto`), 이미지·그 밖의 로컬 파일 링크는 나가는 연결에 넣지 않는다.
- **빈 상태 문구**: "이 문서를 가리키는 문서가 없습니다", "이 문서에서 다른 문서로 가는 링크가 없습니다".
- **기준 시점**: 두 목록 모두 워크스페이스 색인, 곧 **디스크에 저장된 내용** 기준이다. 활성 탭이 `Dirty`이면 나가는 연결 머리에 "저장된 내용 기준" 안내를 붙인다.
- **크기 상한**: 구역마다 500개 문서까지 표시하고 넘으면 "외 N개"를 표시한다.

#### 14.16.2 IPC

| 명령 | 호출 시점 | 인자 | 반환 | 규칙 |
|---|---|---|---|---|
| `get_outgoing_links` | 연결 패널 열기·문서 활성화·`workspace://links-updated` | `rel` | `OutgoingLinksResult{rel, items, indexedDocs}` | 색인에 든 현재 문서의 나가는 링크. `items`는 줄 오름차순 `OutgoingLinkItem{line, rawHref, status, targetRel?, anchor?}`. 묶음은 JS가 한다 |

- `status`: `ok` | `missingFile` | `missingAnchor` | `outsideRoot`. 판정은 깨진 링크 검사(`check_broken_links`)와 같은 함수를 쓴다. 두 결과가 어긋나면 안 된다.
- `targetRel`은 루트 기준 상대 경로이며 `outsideRoot`에서는 넣지 않는다. 절대 경로는 어떤 경우에도 반환하지 않는다(§2.6.3).
- 색인에 없는 `rel`(색인 구축 전, 숨김 폴더 등)은 빈 `items`와 `indexedDocs`를 돌려준다. 패널은 구축 중이면 "색인 구축 중"을 표시한다.
- 새 명령은 [AGENTS 규칙](AGENTS.md)대로 명령 매니페스트·핸들러·capability·미리보기(`mock-tauri.js`) 네 곳에 등록하고, 구현 시 §2.5 표에 옮긴다.

#### 14.16.3 갱신과 표시 안전

- 문서 활성화, 저장 완료, `workspace://links-updated` 수신 때 두 목록을 다시 요청한다. 패널이 닫혀 있으면 열 때 요청한다. 늦게 온 응답은 요청 순번과 현재 `rel`로 버린다(현행 백링크와 같음).
- 경로·앵커·`rawHref`·줄 번호는 모두 `textContent`로 넣는다(§2.6.4).

#### 14.16.4 수용 기준

| 항목 | 합격 기준 |
|---|---|
| 목록 정확성 | ① 시험 문서 집합에서 나가는 연결의 대상·앵커·줄·`status`가 기대 표와 일치 ② 같은 문서 앵커·외부 URL·이미지 링크가 나가는 연결에 0건 ③ 나가는 연결의 깨진 항목이 같은 문서에 대한 `check_broken_links` 결과와 일치 ④ 들어오는 연결 묶음의 줄 목록이 `get_backlinks` 항목과 일치 |
| 갱신 | 현재 문서에 링크를 추가·삭제해 저장하거나 다른 문서가 외부에서 링크를 바꾸면 1초 안에 두 목록에 반영 |
| 이동 | ① 정상 대상 클릭이 §6.4 탭 규칙대로 열기·전환 ② 깨진 대상 클릭은 문서를 열지 않고 현재 문서의 해당 줄로 이동 ③ 루트 밖 대상은 경로를 해석해 보여 주지 않음 |
| 안전 | `rawHref`·경로에 `<img onerror>` 등 HTML이 있어도 글자 그대로 표시, 실행 0건, CSP 위반 0건 |
| 성능 | P08 시험 집합(1,000문서)에서 링크 500개 문서의 `get_outgoing_links` 응답 < 50ms, 패널 표시 < 100ms |

### 14.17 문서 검증 CLI와 MCP

**상태** — 단계 미배정(미착수). 에이전트 연동은 P12 리뷰 흐름(§14.13), 문서 검증 CLI, 읽기 전용 MCP 순으로 진행한다.

#### 14.17.1 문서 검증 CLI

- 별도 콘솔 실행 파일 `glide-cli`(`glide-cli.exe`)를 후보로 둔다. `glide-cli check-links --root . --json`은 앱 창 없이 지정한 폴더의 저장된 Markdown에서 없는 파일·앵커와 루트 밖 링크를 찾는다. 외부 URL에 접속하지 않는다.
- `--json`은 검사 결과를 UTF-8 JSON 보고서 하나로 표준 출력에 쓰고, 실행 오류는 표준 오류에 기록한다. 보고서에 출처 상대 경로, 1부터 시작하는 줄 번호, 판정 사유와 검사 완료 여부를 담는다.
- 종료 코드는 검사 완료·문제 없음 `0`, 검사 완료·문제 발견 `1`, 인수 오류·취소·색인 한도 등으로 검사를 완료할 수 없음 `2`를 사용한다. 일부만 검사한 경우에는 발견 목록이 비어도 정상 완료로 처리하지 않는다.

#### 14.17.2 읽기 전용 MCP

- `glide-cli mcp --root <dir>`을 로컬 [MCP stdio 서버](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#stdio)로 실행한다. 외부 에이전트가 특정 문서의 백링크와 작업 폴더의 깨진 링크를 조회한다.
- 사용자가 실행 설정에서 지정한 루트 하나를 서버 프로세스에 고정한다. Glide에서 여러 프로젝트를 열거나 활성 폴더를 바꿔도 조회 범위는 바뀌지 않는다. 요청에서 문서를 지정할 때는 그 루트에 대한 상대 경로를 받는다.
- CLI와 MCP는 앱에 있는 Rust 색인·백링크·링크 판정 로직(§3.4, §14.16)을 재사용한다. 저장된 디스크 내용을 조회하고, 색인 한도로 일부만 반영됐으면 응답에 표시한다. 공통 경로 정책(§2.6.3)과 트리 제외 규칙(§3.2)을 적용한다. 출력에는 루트 기준 상대 경로만 넣고, 루트 밖 링크는 출처·줄 번호·판정 사유를 반환한다.

#### 14.17.3 수용 기준

| 항목 | 합격 기준 |
|---|---|
| 판정 일치 | 같은 파일 집합에서 앱·CLI·MCP의 깨진 링크 위치와 사유가 일치하고, MCP 백링크가 앱과 일치한다. |
| CLI 자동화 | Windows·macOS에서 앱을 열지 않고 실행한다. 정상·링크 오류·불완전 검사 각각의 종료 코드와 JSON 출력을 확인한다. |
| MCP 프로젝트 격리 | 두 프로젝트에 이름이 같은 문서를 두고 각 서버가 지정한 루트의 결과만 반환하는지 확인한다. 루트 밖을 가리키는 심볼릭 링크·Windows junction을 따라 읽지 않으며 절대 경로를 반환하지 않는다. |

#### 14.17.4 내장 에이전트 검토 조건

P12의 리뷰 메모 → 외부 에이전트 수정 → Glide Diff 흐름을 써본 뒤, 요청 전달이나 수정 결과 추적에서 반복되는 불편이 있는지 확인한다. 앱에서 직접 실행할 필요가 확인되면 모델 호출·세션 관리와 사용자가 Diff로 수정안을 확인하는 흐름을 별도 단계로 검토한다.

### 14.18 라이브 프리뷰 보완

**상태** — 0.1 버전대 범위, 보완 항목 수집 전. 현재 동작은 [§3.3](#33-모드-전환-cmdctrle)이 기준이며, 이 절은 사용 중 불편한 점을 모아 고치는 절차를 정한다. 기본값은 꺼짐을 유지하고, 켜짐으로 바꾸려면 따로 결정한다.

#### 14.18.1 점검 영역

아래는 항목을 모으기 위한 점검 영역이며, 확인된 결함 목록이 아니다.

| 영역 | 확인할 내용 |
|---|---|
| 커서·기호 표시 | 기호가 나타나거나 사라질 때 글자 위치가 밀리는지, 방향키·클릭 위치가 정확한지 |
| 표 | 셀 입력, 셀 이동, 행·열 추가와 삭제 |
| 화면 일치 | 읽기 화면과의 모양 차이, 모드 전환 때 스크롤 위치 유지 |
| 입력 | 한글 조합, 목록 들여쓰기, 코드 블록 편집 |
| 속도 | 긴 문서의 입력·스크롤 응답 |

#### 14.18.2 항목 기록

항목마다 재현 문서와 순서, 현재 동작, 원하는 동작을 적는다. 동작을 바꾸는 항목은 §3.3을 먼저 고친 뒤 구현한다.

| 번호 | 영역 | 재현 | 현재 동작 | 원하는 동작 |
|---|---|---|---|---|

#### 14.18.3 완료 기준

- 기록한 항목이 모두 재현 순서대로 원하는 동작을 보인다. 미루는 항목은 사유를 적는다.
- 저장·실행 취소·미저장 표시·충돌 처리(§6.1)가 원문 편집과 같게 유지된다.
- 수정한 범위의 [검증 절차](docs/VALIDATION.md)를 통과한다.
