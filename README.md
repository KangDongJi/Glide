# MarkGlide

<img src="packaging/icon/icon-256.png" width="96" alt="MarkGlide 아이콘" align="right">

Rust(Tauri 2)로 만든 초경량 Markdown 뷰어·에디터입니다. 개발 기술서, 아키텍처 설계서, AI 에이전트가 **지금 작성 중인** `.md`를 빠르게 열고, 외부에서 바뀌는 내용을 읽던 위치에서 확인하며, 원본 형식을 유지해 편집할 수 있습니다.

- **Node/npm 없이** Rust 도구만으로 빌드합니다. UI는 정적 HTML/CSS/JS이며 실행 파일에 내장됩니다.
- 대상 플랫폼은 macOS·Windows입니다. Linux는 공식 지원하지 않습니다.

> P01~P08의 MVP 기능이 구현되어 있습니다. 플랫폼별 실기·배포 검증 상태는 [인계 문서](docs/HANDOFF.md)를 참고하세요.

## 주요 기능

**보기**
- comrak(GFM) 렌더링 → ammonia 정화. 문서 안의 `<script>`·`on*`·`javascript:` 링크는 실행되지 않습니다.
- YAML frontmatter를 표로 표시합니다.
- 워크스페이스 폴더의 문서 트리와 필터를 제공합니다.
- **실시간 감시**: 외부에서 파일이 바뀌면 바로 다시 그립니다. AI가 연속으로 써도 보던 문단(스크롤 앵커)을 유지합니다.
- UTF-8(BOM 포함), CP949 추정, UTF-16(BOM 포함, 읽기 전용)과 줄바꿈 형식을 감지합니다.
- Mermaid·KaTeX·코드 강조, 섹션 접기, 목차를 지원합니다. 뷰어 미니맵으로 스크롤할 수 있고 문서 메뉴에서 표시 여부를 바꿀 수 있습니다.
- Mermaid ERD와 PostgreSQL·MySQL·SQLite DDL을 ERD로 볼 수 있습니다.
- 라이트/다크 테마, 네이티브 인쇄·PDF.

**편집**
- CodeMirror 6 분할 편집과 미리보기(`Cmd/Ctrl+E`로 전환).
- 저장과 충돌 복구:
  - 무편집 저장 시 원본 바이트를 그대로 보존합니다.
  - 외부 변경과 충돌하면 감지하고, Diff를 보여 줍니다.
  - 파일 교체 등에서 실패하면 편집본을 유지하고 복구 사본을 남깁니다.
- 클립보드 이미지를 붙여넣으면 문서 옆 `assets/`에 PNG로 저장하고 링크를 넣습니다.

**워크스페이스**
- 빠른 열기(`Cmd/Ctrl+K`), 전체 문서 검색(`Cmd/Ctrl+Shift+F`), 최근 문서와 이동 기록을 제공합니다.
- 백링크와 깨진 링크를 확인할 수 있습니다. 시스템 Git이 설치된 워크스페이스 저장소에서는 `HEAD` 대비 작업 트리의 변경을 본문 오른쪽 여백에 표시합니다.
- 로컬 이미지·Mermaid·KaTeX를 포함한 단일 HTML을 내보내 오프라인에서 열 수 있습니다.

**보안**
- 파일 접근은 워크스페이스 루트 안으로 제한됩니다.
- 로컬 이미지는 전용 `mdlocal` 프로토콜로 읽습니다. 원격 이미지는 기본 차단되며 열린 문서에서 사용자가 허용하면 Rust 프록시로 가져옵니다.
- CSP를 적용하고, 명령마다 capability로 권한을 줍니다.

## 빌드

Rust와 `tauri-cli` 2가 필요합니다. macOS는 Xcode 또는 Command Line Tools, Windows는 MSVC Rust 도구 체인과 C++ Build Tools, WebView2를 사용합니다. [Tauri 개발 환경](https://v2.tauri.app/start/prerequisites/)

```bash
cargo install tauri-cli --version "^2" --locked
```

```bash
cd src-tauri
cargo tauri dev                              # 개발 실행
cargo tauri build --bundles app,dmg           # macOS 릴리스
cargo tauri build --bundles nsis              # Windows 설치기
cargo tauri build --debug --bundles app       # macOS 수용 시험용
cargo tauri build --debug --no-bundle         # Windows 수용 시험용
```

플랫폼별 배포 설정과 서명·공증 절차는 [배포 안내](docs/RELEASE.md)를 참고하세요.

## 테스트

저장소 루트에서 실행합니다. 수용 시험은 디버그 앱을 띄우므로 GUI 세션이 필요합니다. Windows에서는 `python3` 대신 `python`을 사용할 수 있습니다.

```bash
cargo test --manifest-path src-tauri/Cargo.toml
python3 -I scripts/p1b_acceptance.py         # 뷰어
python3 -I scripts/p2_acceptance.py          # 편집
python3 -I scripts/p5_acceptance.py          # 링크, Git 변경 표시, 단일 HTML
```

- 단계별 수용 시험은 [인계 문서의 시험 표](docs/HANDOFF.md#수용-시험)에 있습니다.
- macOS에서 렌더링 출력을 의도적으로 바꿨다면 `UPDATE_GOLDEN=1 cargo test --manifest-path src-tauri/Cargo.toml golden`으로 골든 파일을 갱신하고, 바뀐 `src-tauri/tests/render/*.html`을 직접 검토하세요.

브라우저에서 UI 디자인만 볼 때는 모의 Tauri API를 쓰는 미리보기 서버를 띄웁니다.

```bash
python3 -I devtools/preview/serve.py         # http://localhost:8766/preview
```

## 로드맵

P01~P08은 MVP, P09~P11은 후속 개발입니다. 단계별 범위와 선행 조건은 [개발 로드맵](docs/ROADMAP.md)에 있습니다.

| 단계 | 주요 범위 | 상태 |
|---|---|---|
| P01 앱 셸 | Tauri 셸, 보안 경계, 열기 요청, 인쇄·테마 | 구현 완료 |
| P02 뷰어 코어 | 렌더링, 트리, 감시, 스크롤 앵커, 인코딩 | 구현 완료 |
| P03 편집 | 편집기, 저장 절차, 충돌 처리, 이미지 붙여넣기 | 구현 완료 |
| P04 렌더링 확장 | Mermaid·KaTeX, 코드와 섹션 도구, 외부 변경 표시, 뷰어 미니맵, 원격 이미지 | 구현 완료 |
| P05 읽기 화면 보강 | 앵커 이동, 본문 폭·테마, 감시·탐색 보강 | 구현 완료 |
| P06 ERD | ERD 뷰어, DDL → ERD | 구현 완료 |
| P07 편의·배포 | 빠른 열기, 전체 검색, 이동 기록, 세션 복원, 배포 설정 | 구현 완료 |
| P08 문서 연결·내보내기 | 깨진 링크 검사, 백링크, Git 변경 표시, 단일 HTML 내보내기 | 구현 완료 |
| P09 에이전트 문서 도구 | 외부 변경 타임라인, 읽기 모드 체크박스, 외부 편집기 연동 | 계획 |
| P10 플로차트 도구 | 노드·경로 탐색, 원문 위치 이동 | 계획 |
| P11 문서 탭 | 여러 문서 전환, 탭별 편집 상태와 세션 복원 | 계획 |

Windows 디버그 앱과 NSIS 설치를 검증했습니다. Windows 연속 쓰기 스크롤과 대형 문서 성능, macOS P04 재시험 및 배포 검증은 남아 있습니다. [실기 결과와 남은 검증](docs/HANDOFF.md#구현-및-검증-상태)

## 저장소 구조

```
src-tauri/   Rust 백엔드 (명령, 경로 정책, 렌더링, 저장, 감시)
ui/          정적 UI (HTML/CSS/JS), ui/vendor/ 에 내장 라이브러리
scripts/     수용 시험 스크립트
fixtures/    시험용 문서
devtools/    브라우저 미리보기 도구
packaging/   앱 아이콘
docs/        개발 인계, 로드맵, 배포 안내
SPEC.md      기획·설계 기준
```

설계 근거는 [`SPEC.md`](SPEC.md), 현재 진행 상태는 [`docs/HANDOFF.md`](docs/HANDOFF.md)에 있습니다.

## 라이선스

[MIT](LICENSE)

내장 라이브러리의 라이선스는 [`ui/vendor/VENDOR.md`](ui/vendor/VENDOR.md)를 보세요. CodeMirror 6은 MIT입니다.
