---
title: md-viewer 스펙
version: 2.1
status: draft
updated: 2026-12-02
---

# md-viewer — Rust 기반 초경량 기술 문서 뷰어 & 에디터

> [!NOTE]
> v1 스펙에 검토 결과(보안, macOS 파일 열기, 감시/저장 안정성, 렌더링 파이프라인)와 추가 제안 기능을 반영한 수정판입니다.
> `⭐` 표시는 v1 이후 새로 추가된 항목입니다. `P1~P5`는 구현 단계를 뜻합니다(§10).
> v2.1: ERD 뷰어(§4.7), 앱 아이콘(§9.1), 추천 기능 전체 채택과 범위 축소 확정(§11).

---

## 0. 목표와 비목표

**목표**
- macOS·Windows에서 개발 기술서, 아키텍처 설계서, AI 에이전트가 작성 중인 `.md`를 **빠르게 열고 안정적으로 보고 가볍게 고치는** 네이티브 앱
- Node.js/npm 빌드 없이 `cargo build` 하나로 만드는 단일 바이너리
- AI가 파일을 스트리밍으로 쓰는 동안에도 화면이 흔들리지 않고 스크롤이 유지될 것

**비목표 (v2 범위 밖)**
- 실시간 공동 편집, 클라우드 동기화
- WYSIWYG 편집 (원문 + 미리보기 분할 편집만 지원)
- 플러그인 시스템, Linux 공식 지원 (동작은 할 수 있으나 검증 대상 아님)

---

## 1. 기술 스택

### 1.1 Rust 크레이트

| 크레이트 | 용도 | 비고 |
|---|---|---|
| `tao` | 윈도우, 이벤트 루프, macOS `Opened` 이벤트 | |
| `wry` | 네이티브 WebView (WebKit / WebView2), 커스텀 프로토콜, 드래그앤드롭 | |
| `comrak` | GFM 파싱·렌더링 | `alerts` 확장이 있는 버전(0.29+) |
| `notify` + `notify-debouncer-full` | 파일·디렉터리 감시, 디바운스 | |
| `ignore` | 트리 스캔 및 감시 제외 규칙(`.gitignore` 존중) | |
| `serde`, `serde_json` | IPC 메시지 | |
| `serde_yaml` (또는 `serde_yml`) | Frontmatter 파싱 | comrak은 frontmatter를 잘라내기만 함 |
| `ammonia` | 원시 HTML 정리 | §3.4 보안 |
| `similar` | 외부 변경 Diff | |
| `encoding_rs` | UTF-8 외 인코딩(CP949 등) 감지·변환 | |
| `arboard` | 클립보드 이미지 읽기·쓰기 | WebView 클립보드 API 제약 회피 |
| `opener` (또는 `open`) | 외부 링크, Finder/탐색기에서 보기 | |
| `rfd` | 파일·폴더 열기 대화상자 | |
| `sha2` (또는 `blake3`) | 저장 해시 비교 | |
| `dirs` | 설정·세션 저장 경로 | |
| `sqlparser` ⭐ | ` ```sql ` DDL → ERD 변환 (§4.7) | 여러 SQL 방언 지원, P3 |
| `png` ⭐ | 실행 중 창 아이콘(내장 PNG → RGBA) | |
| `winresource` ⭐ (build-dependency) | Windows `.exe`에 아이콘·버전 정보 내장 | `build.rs`, Windows 대상만 |

### 1.2 프론트엔드 라이브러리

| 라이브러리 | 용도 | CDN 차단 시 폴백 |
|---|---|---|
| Monaco Editor (AMD 로더) | 편집 모드 에디터 + 코드 미니맵 | `<textarea>` 기본 에디터 (줄 번호, 탭 들여쓰기만) |
| `mermaid` | 다이어그램 | 원본 코드 블록 + "오프라인: 다이어그램 미표시" 배지 |
| `svg-pan-zoom` | 다이어그램 줌·팬 | 정적 SVG |
| `highlight.js` | 구문 강조 | 단색 코드 블록 (줄 번호·복사·접기는 자체 구현이라 유지) |
| `KaTeX` | 수식 | 원문 `$...$` 고정폭 표시 |

- 모든 `<script>`/`<link>` 선언은 `index.html` 상단 한 블록에 모아 둔다. 오프라인 내장으로 바꿀 때 URL만 커스텀 프로토콜 경로(`app://vendor/...`)로 교체하면 되도록 한다.
- 각 라이브러리 로딩 실패는 `onerror`로 감지해 상단 상태 바에 "오프라인 모드: Mermaid·KaTeX 비활성" 식으로 한 줄 안내한다.
- **P4 오프라인 내장**: Monaco는 내장 시 용량이 커서 "초경량" 목표와 충돌한다. 내장 빌드는 미리 번들한 CodeMirror 6 단일 JS 파일로 교체하는 것을 기본안으로 한다. 에디터 모듈은 `editor.js`의 공통 인터페이스(`getValue/setValue/onChange/revealLine/getScrollLine`) 뒤에 숨긴다.

---

## 2. 아키텍처

### 2.1 디렉터리 구조

```
md-viewer/
├─ Cargo.toml
├─ build.rs                 # (선택) Windows 아이콘·매니페스트
├─ src/
│  ├─ main.rs               # CLI 인자, 이벤트 루프, 윈도우/WebView 생성
│  ├─ app.rs                # 앱 상태(현재 문서, 루트, 해시, dirty 여부)
│  ├─ ipc.rs                # JS↔Rust 메시지 정의와 디스패치
│  ├─ render.rs             # comrak 옵션, frontmatter, sanitize, sourcepos
│  ├─ tree.rs               # 디렉터리 트리 스캔 (ignore 규칙)
│  ├─ watcher.rs            # notify 감시, 디바운스, 자기 저장 무시
│  ├─ protocol.rs           # 커스텀 프로토콜(앱 자원, 로컬 이미지)
│  ├─ fileio.rs             # 인코딩·줄바꿈·BOM 보존 읽기/쓰기, 원자적 저장
│  ├─ search.rs             # ⭐ 워크스페이스 전체 검색
│  ├─ erd.rs                # ⭐ SQL DDL → Mermaid erDiagram 변환 (sqlparser)
│  └─ session.rs            # ⭐ 최근 파일, 창 크기, 스크롤 위치 저장
├─ assets/
│  ├─ index.html            # 레이아웃 골격 + 라이브러리 선언부
│  ├─ app.css               # 테마, 3단 레이아웃, 인쇄 스타일
│  ├─ app.js                # 상태, IPC 브리지, 단축키, 사이드바, 검색
│  ├─ viewer.js             # 본문 교체, 미니맵/TOC, 섹션 복사, Diff
│  ├─ editor.js             # 에디터 추상화, 스크롤 동기화, 붙여넣기
│  ├─ diagram.js            # Mermaid 렌더/폴백, 줌, 내보내기
│  └─ erd.js                # ⭐ ERD 도구(테이블 목록, 연관 강조, 컬럼 상세)
├─ prototypes/
│  └─ erd-viewer.html       # ⭐ ERD 뷰어 UI 프로토타입 (브라우저에서 바로 열림)
└─ packaging/
   ├─ icon/                 # ⭐ icon.svg(원본), icon-1024.png, icon.icns, icon.ico, build-icons.sh
   ├─ macos/Info.plist      # CFBundleDocumentTypes, CFBundleIconFile
   └─ windows/              # 레지스트리 등록 스크립트, 설치기 설정
```

모든 `assets/*`는 `include_str!`로 바이너리에 내장하고, `protocol.rs`가 `app://` 경로로 서빙한다.

### 2.2 스레드 모델

- `tao` 이벤트 루프는 메인 스레드에서만 돈다. WebView 조작(`evaluate_script`)도 메인 스레드에서만 한다.
- 감시, 트리 스캔, 워크스페이스 검색, 렌더링 같은 무거운 작업은 백그라운드 스레드에서 처리한다. 결과는 `EventLoopProxy<UserEvent>`로 메인 스레드에 보낸다.
- `UserEvent` 예: `FileChanged`, `TreeChanged`, `RenderDone{seq}`, `SearchResult`, `OpenPaths`(macOS Opened, 드래그앤드롭, 두 번째 인스턴스).

### 2.3 렌더링 파이프라인

```
원문(String)
 → frontmatter 분리 + YAML 파싱 (serde_yaml)
 → comrak (GFM + alerts + math_dollars + front_matter + sourcepos)
 → ammonia sanitize (허용 목록: data-sourcepos, class, id, math 관련 속성)
 → 상대 이미지 src를 app://local/<상대경로> 로 재작성
 → JS로 전달: { html, frontmatter, source, hash, seq }
 → JS 후처리: highlight.js / 줄 번호 / KaTeX / Mermaid / 미니맵·TOC 재계산
```

- **`sourcepos` 필수**: 스크롤 동기화, 섹션 복사, Diff 하이라이트, 미니맵↔에디터 위치 대응이 모두 `data-sourcepos`에 의존한다.
- **편집 미리보기**: 입력 후 120ms 디바운스 → `render` IPC → Rust 렌더링 → 응답. 요청마다 `seq`를 붙이고, 이전 `seq`의 응답은 버린다.
- **Mermaid**: comrak이 출력한 `<pre><code class="language-mermaid">`를 JS가 다이어그램 컨테이너로 바꾼다. 원본 코드는 `data-src`에 보관한다(테마 전환·재렌더링용).

### 2.4 커스텀 프로토콜

| 경로 | 내용 |
|---|---|
| `app://ui/index.html`, `app://ui/*.js|css` | 내장 UI 자원 |
| `app://vendor/*` | (P4) 오프라인 내장 라이브러리 |
| `app://local/<경로>` | 현재 문서 기준 상대 경로의 로컬 이미지·첨부 |

- macOS는 `app://...`, Windows(WebView2)는 `http(s)://app.localhost/...` 형태가 된다. 하드코딩하지 말고 Rust가 시작 시 `window.__BASE__`로 주입한다.
- 보안 컨텍스트(클립보드 API 등)를 위해 Windows는 `https` 스킴 옵션을 쓴다.
- `with_html` 대신 커스텀 프로토콜로 `index.html`을 로드한다. 상대 경로와 origin 문제를 피하기 위해서다.

### 2.5 IPC 메시지 (JSON, `{ "type": ..., ... }`)

**JS → Rust**

| type | 필드 | 동작 |
|---|---|---|
| `ready` | — | 초기 문서·트리·세션 상태 요청 |
| `open` | `path`, `anchor?` | 문서 전환 (미저장 확인은 JS가 먼저 처리) |
| `render` | `text`, `seq` | 편집 중 미리보기 렌더링 |
| `save` | `text`, `baseHash` | 저장. `baseHash`가 디스크 해시와 다르면 `conflict` 응답 |
| `pasteImage` | `mime?` | Rust가 `arboard`로 클립보드 이미지를 읽어 `./assets/`에 저장 |
| `openExternal` | `url` | `http/https/mailto`만 허용 |
| `reveal` | `path` | Finder/탐색기에서 보기 |
| `pickFile` / `pickFolder` | — | `rfd` 대화상자 |
| `copyImage` | `pngBase64` | 다이어그램 PNG 클립보드 복사 (`arboard`) |
| `saveExport` | `name`, `dataBase64`, `kind` | SVG/PNG/HTML 저장 대화상자 |
| `search` ⭐ | `query`, `opts` | 워크스페이스 전체 검색 |
| `setTitle` | `dirty` | 타이틀바 `●` 표시 |
| `sessionSave` | `scroll`, `mode`, 패널 상태 | 세션 저장 |

**Rust → JS** (`window.__onHost(msg)` 호출)

| type | 필드 |
|---|---|
| `doc` | `path`, `rel`, `html`, `frontmatter`, `source`, `hash`, `encoding`, `eol` |
| `externalChange` | `html`, `source`, `hash`, `prevSource` (Diff용) |
| `conflict` | `diskSource`, `diskHash` |
| `saved` | `hash` |
| `rendered` | `html`, `seq` |
| `tree` | 트리 JSON (`name`, `rel`, `kind`, `children`, `title?`, `status?`) |
| `searchResult` ⭐ | `[ { rel, line, preview } ]` |
| `toast` | `level`, `message` |

### 2.6 보안 모델

1. **원시 HTML 정리**: comrak `render.unsafe_`는 끈 상태를 기본으로 한다. 설정에서 원시 HTML을 허용하면 반드시 `ammonia`로 정리한다. `<script>`, 인라인 이벤트 핸들러, `javascript:` URL은 어떤 경우에도 제거한다.
2. **경로 검증**: IPC와 `app://local`로 들어오는 모든 경로는 `canonicalize()`한 뒤 **워크스페이스 루트 안**인지 확인한다. 벗어나면 거부하고 로그를 남긴다.
3. **네비게이션 차단**: `with_navigation_handler`로 `app://` 외의 이동을 모두 막는다. `http/https`는 `opener`로 시스템 브라우저에 넘긴다.
4. **CSP**: `index.html`에 CSP 메타를 둔다. 스크립트는 `app:` 와 허용된 CDN 호스트만 쓴다.
5. **IPC 출처**: IPC 핸들러는 메인 프레임의 `app://ui` origin에서 온 메시지만 처리한다.

---

## 3. 레이아웃과 모드

### 3.1 3단 레이아웃

```
┌──────────┬──────────────────────────────┬─────────┐
│ 사이드바  │ 본문 뷰어 / 분할 에디터          │ 미니맵   │
│ (트리)    │                              │ / 목차   │
└──────────┴──────────────────────────────┴─────────┘
   Cmd+\                  Cmd+E               Cmd+Shift+\ ⭐
```

- 좌측·우측 패널은 각각 독립적으로 접기/펼치기, 드래그로 너비 조절. 상태는 세션에 저장한다.
- 창 너비가 900px보다 좁으면 우측 패널을 자동으로 접는다 ⭐.

### 3.2 좌측 문서 트리 (노션 스타일)

- 루트는 CLI로 지정한 디렉터리, 없으면 현재 문서의 상위 폴더.
- `.md`/`.markdown` 파일과 그 파일을 포함하는 폴더만 표시하고, `▸`/`▾`로 접기·펼치기. 현재 문서를 강조하고 자동으로 펼쳐 보이게 한다.
- 상단 필터 입력창: 파일명과 **문서 제목**(첫 H1 또는 frontmatter `title`)으로 필터.
- 제외 규칙: `.gitignore` + 기본 목록(`node_modules`, `.git`, `target`, `dist`, `build`, `.venv`). 최대 깊이 기본 8.
- 다른 문서를 클릭할 때 미저장 변경이 있으면 **저장 / 저장 안 함 / 취소** 모달을 띄운다.
- `notify`와 연동해 추가·삭제·이름 변경을 실시간으로 반영한다(트리 갱신은 500ms 디바운스).
- ⭐ frontmatter `status` 값(`draft`, `review`, `approved` 등)을 트리 항목 옆에 작은 배지로 표시.
- ⭐ 우클릭 메뉴: Finder/탐색기에서 보기, 상대 경로 복사, 새 문서 만들기.

### 3.3 모드 전환 (`Cmd/Ctrl+E`)

**뷰어 모드 (기본)**
- 렌더링 본문 + 우측 패널(미니맵 ↔ 목차 토글).
- 미니맵은 Canvas 대신 **본문 DOM을 `transform: scale()`로 축소 복제**하는 방식으로 만든다. Mermaid와 표가 그대로 보이고 구현이 단순하다. 현재 보이는 영역 표시, 클릭·드래그로 이동.
- 목차: H1~H4, ⭐ 스크롤 스파이(현재 섹션 강조).

**편집 모드 (좌우 분할)**
- 좌측 원문 에디터(Monaco, 코드 미니맵 활성), 우측 실시간 미리보기.
- 스크롤 동기화: 에디터의 첫 표시 줄 → `data-sourcepos`로 가장 가까운 블록을 찾아 맞추고, 반대 방향도 지원. 동기화 on/off 토글.
- ⭐ 미리보기에서 블록을 더블클릭하면 에디터의 해당 줄로 이동.

### 3.4 검색

- `Cmd/Ctrl+F`: 현재 문서 검색, 이전/다음 이동, 일치 개수 표시. 편집 모드에서는 에디터 포커스면 Monaco 검색, 미리보기 포커스면 본문 검색.
- ⭐ `Cmd/Ctrl+Shift+F`: 워크스페이스 전체 검색(Rust가 `ignore` 규칙으로 순회). 결과 클릭 시 해당 문서를 열고 그 줄로 이동.

### 3.5 저장

- 수정 시 타이틀바와 탭 제목에 `●` 표시.
- `Cmd/Ctrl+S` → `save{text, baseHash}`. Rust는 디스크의 현재 해시가 `baseHash`와 같은지 확인한 뒤 **임시 파일 작성 → rename**으로 원자적 저장한다.
- 원래 인코딩, 줄바꿈(LF/CRLF), BOM을 그대로 보존한다.
- **자기 저장 무시**: 시간 기반 플래그 대신, 마지막으로 저장한 내용의 해시를 기억해 두었다가 변경 이벤트의 파일 해시가 같으면 무시한다.
- 창을 닫을 때(`CloseRequested`) 미저장 확인.

---

## 4. 기술서 특화 렌더링

### 4.1 comrak 옵션

| 옵션 | 값 |
|---|---|
| `extension.table`, `tasklist`, `strikethrough`, `autolink` | on |
| `extension.alerts` | on (`[!NOTE]` `[!TIP]` `[!IMPORTANT]` `[!WARNING]` `[!CAUTION]`) |
| `extension.math_dollars` | on (KaTeX 후처리) |
| `extension.front_matter_delimiter` | `"---"` |
| `extension.footnotes` ⭐ | on |
| `extension.header_ids` | `""` (헤더 앵커 생성) |
| `render.sourcepos` | on |
| `render.unsafe_` | off (기본값) |

### 4.2 Frontmatter
- YAML을 파싱해 본문 상단에 2열 메타데이터 표로 렌더링. 배열은 태그 칩, 날짜는 그대로 표시.
- 파싱 실패 시 원문 YAML을 코드 블록으로 보여 주고 경고 배지를 붙인다.

### 4.3 수식
- comrak `math_dollars` 출력 요소에 KaTeX `render()`를 직접 호출한다. `auto-render`는 쓰지 않는다(이중 처리 방지).
- 수식 오류는 해당 위치에만 빨간 원문을 표시하고 문서 렌더링은 계속한다.

### 4.4 Mermaid
- 라이트·다크 테마 자동 연동. 테마가 바뀌면 `data-src`에서 다시 렌더링한다.
- 각 다이어그램에 `svg-pan-zoom`: 휠 확대·축소, 드래그 이동, 줌 리셋.
- 우측 상단 도구: 전체화면 모달, SVG/PNG 다운로드, 클립보드 복사(PNG는 `arboard`, SVG는 텍스트), ⭐ 원본 코드 보기 토글.
- 인쇄 전(`beforeprint`) 모든 다이어그램의 줌·팬을 리셋한다.

### 4.5 코드 블록
- 구문 강조, 줄 번호(자체 구현), 복사 버튼, 30줄 넘으면 접기/펼치기.
- ⭐ 언어 라벨 표시, ` ```rust title="src/main.rs" ` 형식의 파일명 표시.
- ⭐ ` ```diff ` 블록은 추가/삭제 줄 배경색.

### 4.6 표 ⭐
- 넓은 표는 가로 스크롤 컨테이너에 넣는다.
- 표 우측 상단에 "TSV로 복사"(스프레드시트 붙여넣기용), "Markdown으로 복사".

### 4.7 ERD 뷰어 ⭐

별도 앱이 아니라 **Mermaid 다이어그램 기능의 확장**으로 넣는다. 렌더링 엔진(Mermaid `erDiagram`)과 줌·내보내기·오류 폴백(§4.4, §5.1)을 그대로 재사용하고, ERD 전용 도구만 덧붙인다. UI는 `prototypes/erd-viewer.html`로 검증했다.

**입력 형식**
| 형식 | 처리 | 단계 |
|---|---|---|
| ` ```mermaid ` 안의 `erDiagram` | 그대로 렌더링 + ERD 도구 | P3 (필수) |
| ` ```sql ` 블록 중 `CREATE TABLE`이 있는 것 | 코드 블록 우측 상단 "ERD로 보기" 토글. Rust `sqlparser`가 PK·FK·UNIQUE·NOT NULL을 읽어 `erDiagram`으로 변환 | P3 (필수) |
| 문서 전체가 `.sql` 파일 | 트리에 표시하지 않음 (범위 밖) | — |

**ERD 도구 (다이어그램 확대 모달과 본문 인라인 모두)**
- **테이블 목록 패널**: 테이블명·컬럼명 검색, 컬럼 수 표시. 클릭하면 해당 테이블로 이동.
- **연관 강조**: 테이블을 클릭하면 그 테이블과 직접 연결된 테이블·관계선만 남기고 나머지를 흐리게 한다. 빈 곳을 클릭하면 해제.
- **컬럼 상세**: 선택한 테이블의 컬럼, 타입, PK/FK/UK 배지, 설명, 관계 목록.
- **화면 맞춤 / SVG·PNG 저장 / 오류 시 원문 + "오류 복사"** (§4.4, §5.1과 공통).
- ⭐ **변환 결과 복사**: DDL에서 만든 `erDiagram` 코드를 클립보드로 복사해 문서에 붙여 넣을 수 있게 한다.

**구현 메모 (프로토타입에서 확인한 사항)**
- Mermaid ER SVG에는 `viewBox`가 없을 수 있다. `svg-pan-zoom` 적용 전에 `getBBox()`로 `viewBox`를 지정해야 화면 맞춤이 동작한다.
- 엔티티 그룹 id는 `entity-<이름>-<uuid>` 형식이며 이름에서 `_`가 빠진다(`TEAM_MEMBERS` → `TEAMMEMBERS`). 영숫자만 남겨 정규화한 뒤 원문 모델의 테이블명과 대응시킨다.
- 관계선(`path.relationshipLine`)에는 id가 없다. 선의 양 끝점이 어느 테이블 상자에 가장 가까운지로 연결 대상을 판단한다.
- 사이드바·상세 정보는 SVG가 아니라 **원문 `erDiagram`을 직접 파싱한 모델**에서 만든다(Mermaid 내부 구조 변경에 덜 민감).

**범위 밖 (하지 않음)**
- GUI로 테이블·관계를 편집하거나 드래그로 배치를 바꾸는 기능 (원문 편집으로 대신함)
- 실제 DB 접속으로 스키마 가져오기
- DBML, PlantUML 등 다른 ERD 문법 (필요해지면 DDL과 같은 방식으로 `erDiagram` 변환기를 추가)

---

## 5. AI 생성 문서 특화

### 5.1 Mermaid 오류 폴백
- 다이어그램마다 `try/catch`. 실패하면 오류 메시지·줄 위치 + 원본 코드 + "오류 복사" 버튼("다이어그램 코드 + 오류 메시지"를 한 번에 복사해 AI에게 붙여넣기 좋게).
- ⭐ 스트리밍 중(아래 5.2)에는 오류 표시를 보류하고, 파일이 1초 이상 변하지 않을 때 확정한다. 작성 도중의 미완성 코드가 오류로 깜빡이는 것을 막기 위해서다.

### 5.2 스트리밍 대응
- `notify` 이벤트 250ms 디바운스.
- ⭐ **작성 중 감지**: 3초 안에 변경이 2번 넘게 오면 상단에 "● 외부에서 작성 중" 표시.
- ⭐ **꼬리 추적(Follow) 모드**: 켜면 새 내용이 추가될 때 문서 끝으로 자동 스크롤(`tail -f`처럼). 사용자가 위로 스크롤하면 자동으로 꺼진다.
- ⭐ **미닫힌 코드 펜스 보정**: 스트리밍 중 ` ``` `가 닫히지 않아 문서 나머지가 통째로 코드 블록이 되는 현상을 막는다. 렌더링 전에 펜스 개수가 홀수면 끝에 가상의 닫는 펜스를 붙여 렌더링한다(원본 파일은 건드리지 않음).

### 5.3 섹션 단위 원문 복사 & 접기
- H1~H3에 마우스를 올리면: 섹션 원문 복사, ⭐ 앵커 링크 복사(`file.md#slug`), 접기/펼치기.
- 섹션 범위는 `data-sourcepos`로 "이 헤더부터 같은 레벨 이상의 다음 헤더 직전까지"로 계산한다.

### 5.4 변경 내역 하이라이트
- 외부 변경으로 리로드될 때 `similar`로 이전 원문과 줄 단위 Diff → 해당 `sourcepos` 블록에 추가(초록)/변경(노랑) 표시.
- 하이라이트 토글, 이전/다음 변경점 이동 버튼, 변경 개수 배지.
- 하이라이트는 다음 외부 변경 전까지 유지하고, 끄면 즉시 사라진다.

---

## 6. 파일 처리

### 6.1 리로드와 충돌 보호
- 외부 변경 시 `location.reload()` 없이 본문 DOM만 교체한다. 그다음 Mermaid·수식·미니맵·TOC를 다시 실행하고 스크롤 위치를 유지한다. 위치 기준은 픽셀이 아니라 **현재 화면 최상단 블록의 sourcepos**다(앞쪽 내용이 늘어나도 같은 위치를 보도록).
- 미저장 상태에서 외부 변경이 오면 **외부 변경 반영 / 내 변경 유지 / ⭐ Diff 보기** 중 선택.
- 열린 파일이 삭제되거나 이름이 바뀌면 배너로 알린다("파일이 삭제됨 — 다른 이름으로 저장 / 닫기").

### 6.2 감시
- 감시 대상은 파일이 아니라 **워크스페이스 루트 디렉터리**(재귀, 제외 규칙 적용). 에디터의 원자적 저장(임시 파일 → rename) 이벤트도 같은 파일 변경으로 묶어 처리한다.

### 6.3 인코딩과 줄바꿈
- UTF-8(BOM 포함 여부 기록) → 실패하면 `encoding_rs`로 CP949/EUC-KR 시도 → 그래도 실패하면 읽기 전용으로 열고 경고.
- UTF-8이 아닌 문서는 상태 바에 인코딩을 표시하고, 저장할 때 "원래 인코딩 유지 / UTF-8로 변환"을 묻는다.
- 줄바꿈 형식을 감지해 그대로 저장한다.

### 6.4 링크와 미디어
- 상대 경로 이미지 → `app://local/...` (경로 검증 포함). 이미지가 없으면 깨진 아이콘 대신 경로가 적힌 자리표시자.
- 클립보드 이미지 붙여넣기: 편집 모드에서 `paste` 이벤트를 capture 단계에서 가로챈다 → `pasteImage` IPC → Rust가 `./assets/<문서명>-<YYYYMMDD-HHMMSS>.png`로 저장 → 커서 위치에 `![](./assets/...)` 삽입.
- 외부 링크(`http/https/mailto`) → 시스템 브라우저.
- 상대 `.md` 링크 → 현재 창에서 전환하고 트리 활성 상태 동기화. `#anchor`가 있으면 해당 헤더로 스크롤.
- ⭐ 문서 내 `#anchor` 링크는 부드러운 스크롤.
- 드래그 앤 드롭: `with_drag_drop_handler`로 받는다. `.md` 파일이면 열고, 폴더면 루트를 바꾼다.

### 6.5 테마와 인쇄
- `prefers-color-scheme` 자동 감지·실시간 전환. ⭐ 수동 고정(라이트/다크/시스템) 옵션.
- `@media print`: 사이드바·미니맵·목차·툴바·버튼 숨김, 흰 배경, 다이어그램과 코드 블록에 `break-inside: avoid`, 접힌 섹션·코드는 모두 펼쳐서 출력.

---

## 7. 단축키

| 기능 | macOS | Windows |
|---|---|---|
| 사이드바 토글 | `Cmd+\` | `Ctrl+\` |
| 우측 패널 토글 ⭐ | `Cmd+Shift+\` | `Ctrl+Shift+\` |
| 뷰어/편집 전환 | `Cmd+E` | `Ctrl+E` |
| 문서 내 검색 | `Cmd+F` | `Ctrl+F` |
| 전체 검색 ⭐ | `Cmd+Shift+F` | `Ctrl+Shift+F` |
| 빠른 파일 열기 ⭐ | `Cmd+K` | `Ctrl+K` |
| 파일 열기 대화상자 ⭐ | `Cmd+O` | `Ctrl+O` |
| 저장 | `Cmd+S` | `Ctrl+S` |
| 인쇄/PDF | `Cmd+P` | `Ctrl+P` |
| 뒤로/앞으로 ⭐ | `Cmd+[` / `Cmd+]` | `Alt+←` / `Alt+→` |
| 확대/축소/기본 ⭐ | `Cmd+=` / `Cmd+-` / `Cmd+0` | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| 다음/이전 변경점 ⭐ | `F7` / `Shift+F7` | `F7` / `Shift+F7` |

- 판정은 `(e.metaKey || e.ctrlKey)`로 하고, 툴팁 표기는 `navigator.platform` 기준으로 `⌘` / `Ctrl`을 바꿔 쓴다.
- 편집 모드에서 Monaco가 포커스를 가지면 Monaco 기본 키 바인딩과 충돌하지 않도록 앱 단축키는 `addCommand`로 등록한다.
- Windows 한국어 키보드에서는 `\`가 `₩`로 표시되므로 툴팁에서 함께 표기한다.

---

## 8. 앱 수준 기능

- **CLI**: `md-viewer [파일|폴더] [--root <dir>]`. 인자가 없으면 마지막 세션을 복원하고, 세션도 없으면 열기 화면(최근 파일 + "파일 열기"/"폴더 열기" 버튼)을 보여 준다.
- **macOS 파일 열기**: `tao`의 `Event::Opened { urls }`를 처리한다. Finder 더블클릭과 "다음으로 열기"는 argv가 아니라 이 이벤트로 들어온다.
- **Windows 단일 인스턴스** ⭐: 이미 실행 중이면 두 번째 프로세스는 경로를 named pipe로 넘기고 종료한다. 기존 창이 해당 문서를 연다.
- **세션** ⭐: 최근 파일 20개, 창 위치·크기, 패널 너비·접힘 상태, 문서별 마지막 스크롤 위치(sourcepos), 테마 설정.
- **문서 이동 히스토리** ⭐: 링크와 트리로 이동한 기록에서 뒤로/앞으로.
- **상태 바** ⭐: 인코딩, 줄바꿈, 단어 수, 예상 읽기 시간, 마지막 수정 시각, 감시 상태.

---

## 9. 빌드·배포·파일 연결

### 9.1 앱 아이콘 ⭐
- 디자인 (확정: "Soft Dark"): 남색 차콜 그라디언트 둥근 사각형 위에, 보라 그라디언트로 그린 **"M"**(마크다운)과 가운데 핑크 노드(다이어그램/ERD). M에는 은은한 네온 번짐을 넣고, 양 꼭짓점은 배경색 구멍으로 처리했다.
  - 라이트·다크 자동 전환은 하지 않는다(`.icns`/`.ico`는 단일 이미지). 검토한 다른 시안은 `packaging/icon/options/`에 보관.
- 원본은 `packaging/icon/icon.svg` 하나이고, `packaging/icon/build-icons.sh`가 macOS 기본 도구(`qlmanage`, `sips`, `iconutil`)로 다음 파일을 만든다.
  - `icon-1024.png`: 원본 래스터
  - `icon.icns`: 16~1024px, @2x 포함
  - `icon.ico`: 16·24·32·48·64·128·256px PNG 내장
- **macOS**: `.app/Contents/Resources/icon.icns`에 넣고 `Info.plist`의 `CFBundleIconFile`에 지정. `cargo-packager`/`cargo-bundle` 설정의 `icon`에 경로를 넣으면 자동 처리된다.
- **Windows**: `build.rs`에서 `winresource`로 `icon.ico`를 `.exe` 리소스에 내장(탐색기·작업 표시줄·파일 연결 아이콘). 레지스트리 `DefaultIcon`은 `"<exe 경로>",0`.
- **실행 중 창 아이콘**: `include_bytes!`로 내장한 256px PNG를 `png` 크레이트로 RGBA로 풀어 `tao::window::Icon`으로 지정한다(Windows 제목 표시줄·Alt+Tab). macOS는 번들 아이콘을 그대로 쓴다.

### 9.2 배포와 파일 연결

- **Windows**: `#![windows_subsystem = "windows"]`로 콘솔 창 숨김.
  - WebView2 런타임이 없는 Windows 10을 위해 Evergreen Bootstrapper를 설치기에 포함한다.
  - `.md` 연결은 설치기(WiX/Inno Setup) 또는 `HKCU\Software\Classes` 레지스트리 스크립트로 ProgID와 `OpenWithProgids`를 등록한다.
  - 기본 앱 변경은 Windows 정책상 사용자가 "연결 프로그램 → 항상 이 앱 사용"으로 직접 확정해야 한다.
- **macOS**: `cargo-packager` 또는 `cargo-bundle`로 `.app`을 만든다. `Info.plist`에 `CFBundleDocumentTypes`(`net.daringfireball.markdown`, 확장자 `md`/`markdown`)를 넣고, Finder "정보 가져오기 → 다음으로 열기 → 모두 변경"으로 기본 앱을 지정한다.
  - 배포용이면 코드 서명과 공증이 필요하다. 개인 사용이면 `xattr -dr com.apple.quarantine`으로 충분하다.
- **릴리스 프로필**: `opt-level="z"`, `lto=true`, `codegen-units=1`, `strip=true`, `panic="abort"`로 바이너리 크기를 최소화한다.

---

## 10. 구현 단계와 완료 기준

| 단계 | 범위 | 완료 기준 |
|---|---|---|
| **P1 뷰어 코어** | 창/WebView, 커스텀 프로토콜, comrak 렌더링(GFM·콜아웃·frontmatter·sourcepos), 보안 모델, 트리, 감시+디바운스, DOM 교체 리로드, 상대 이미지·링크, 테마, macOS Opened, 인쇄 | AI가 2분간 스트리밍으로 쓰는 문서를 열어 둬도 스크롤이 튀지 않음. `<script>`가 든 문서에서 스크립트가 실행되지 않음 |
| **P2 편집** | 분할 에디터, 미리보기 IPC(seq), 스크롤 동기화, 저장(해시·원자적·인코딩 보존), 충돌 보호, 미저장 확인, 이미지 붙여넣기, 문서 내 검색 | VS Code와 md-viewer에서 같은 파일을 번갈아 수정해도 데이터 손실·무한 리로드 없음. CRLF 파일 저장 후 `git diff`에 줄바꿈 변경 없음 |
| **P3 기술서·AI 기능** | Mermaid 줌/내보내기/오류 폴백, **ERD 도구 + SQL DDL→ERD**, 코드 블록 도구, KaTeX, 섹션 복사·앵커 복사·접기, Diff 하이라이트, 미니맵/TOC, 꼬리 추적, 미닫힌 펜스 보정, 표 복사 | 문법 오류가 섞인 Mermaid 5개가 있는 문서에서 나머지 본문이 모두 정상 렌더링. `CREATE TABLE` 4개짜리 DDL이 PK·FK·관계까지 맞게 ERD로 표시 |
| **P4 편의·배포** | 빠른 열기, 전체 검색, 히스토리, 세션, 상태 바, 단일 인스턴스, 오프라인 내장, **아이콘**, 패키징·파일 연결 | 네트워크를 끊은 상태에서 기본 렌더링·코드 블록·편집 동작. 두 OS에서 더블클릭으로 열리고 아이콘이 표시됨 |
| **P5 확장** ⭐ | 깨진 링크·이미지 검사 패널, 백링크 패널, Git 변경 표시, 단일 HTML 내보내기 | 각 기능이 1,000개 문서 워크스페이스에서 UI를 멈추지 않음(백그라운드 처리) |

---

## 11. 확정 사항 (v2.1)

v2 검토에서 제안한 항목을 모두 채택하고, 범위 축소안도 확정했다. 아래는 결정 기록이며 상세는 본문 각 절에 반영되어 있다.

### 11.1 필수 (P1~P3에 포함)
| 기능 | 이유 | 위치 |
|---|---|---|
| 미닫힌 코드 펜스 보정 | AI 스트리밍 중 화면 출렁임의 가장 흔한 원인 | §5.2 |
| 꼬리 추적 모드 + "작성 중" 표시 | 에이전트 작업을 실시간으로 지켜보는 용도 | §5.2 |
| 스트리밍 중 Mermaid 오류 표시 보류 | 미완성 다이어그램의 오류 깜빡임 방지 | §5.1 |
| sourcepos 기준 스크롤 유지 | 앞쪽에 내용이 추가돼도 보던 위치 유지 | §6.1 |
| 인코딩·줄바꿈·BOM 보존 | 한국어 Windows 문서 손상, Git diff 오염 방지 | §6.3 |
| 섹션 앵커 링크 복사 | 리뷰·AI 프롬프트에 정확한 위치 전달 | §5.3 |
| ERD 뷰어 (`erDiagram` + SQL DDL 변환) | 아키텍처 설계서의 핵심 다이어그램 | §4.7 |
| 표 TSV 복사, ` ```diff ` 강조, 코드 파일명 표시 | 기술서에 자주 나오는 형식 | §4.5, §4.6 |

### 11.2 넣으면 좋은 것 (P4)
빠른 파일 열기(`Cmd+K`), 워크스페이스 전체 검색, 뒤로/앞으로 히스토리, 세션 복원, 상태 바, frontmatter `status` 배지, Windows 단일 인스턴스, 앱 아이콘.

### 11.3 확장 (P5)
| 기능 | 메모 |
|---|---|
| 깨진 링크·이미지 검사 패널 | AI 문서가 존재하지 않는 경로를 자주 참조함. 전체 검색 인덱스 재사용 |
| 백링크 패널 | 현재 문서를 링크하는 문서 목록. 같은 인덱스 재사용 |
| Git 변경 표시 | `git` CLI 호출로 HEAD 대비 추가·수정 블록 표시. 저장소가 아니면 비활성 |
| 단일 HTML 내보내기 | 라이브러리 오프라인 내장(P4) 이후 CSS·JS·이미지를 인라인으로 묶어 공유용 파일 생성 |

### 11.4 범위 축소 (확정)
| 원래 계획 | 변경 | 이유 |
|---|---|---|
| 뷰어 미니맵을 Canvas로 직접 그리기 | 본문 DOM을 `transform: scale()`로 축소 복제 | 구현량 대폭 감소, 다이어그램·표가 그대로 보임 |
| Monaco 오프라인 내장 | 미리 번들한 CodeMirror 6 단일 파일로 교체 | "초경량" 목표 유지 |
| 다이어그램 SVG를 클립보드 "이미지"로 복사 | PNG만 이미지로 복사(`arboard`), SVG는 텍스트 복사 | 플랫폼별 클립보드 차이 회피 |
| ERD GUI 편집·드래그 배치 | 하지 않음 (원문 편집으로 대신) | 렌더링 엔진(Mermaid) 자동 배치와 충돌, 비용 대비 효용 낮음 |
| ERD용 DB 접속, DBML·PlantUML 지원 | 하지 않음 | 문서 뷰어 범위 밖 |
| Linux 공식 지원 | 검증 대상에서 제외 | 대상 OS는 macOS·Windows |
