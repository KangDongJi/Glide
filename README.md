# Glide

<img src="packaging/icon/icon-256.png" width="96" alt="Glide 아이콘" align="right">

Glide는 macOS와 Windows용 Markdown 뷰어·에디터입니다. 기술 문서를 읽는 동안 외부에서 파일이 바뀌면 보던 문단을 기준으로 화면을 갱신하고, 편집할 때 원본의 인코딩과 줄바꿈 형식을 보존합니다.

## 주요 기능

- **읽기** — GFM, Mermaid·ERD, KaTeX, 코드 강조, 접을 수 있는 섹션, 목차와 미니맵을 지원합니다. YAML 속성은 제목 위의 **문서 정보**에 기본 펼침 상태로 표시합니다. UTF-8과 CP949를 감지하고, BOM이 있는 UTF-16은 읽기 전용으로 엽니다.
- **편집** — CodeMirror 6 라이브 프리뷰, 원문 편집, 원문과 미리보기 분할을 지원합니다. 읽기 화면에서 저장된 문서의 체크박스를 바꿀 수 있습니다. 라이브 프리뷰를 끄면 더블클릭이나 `F2`로 블록을 직접 편집할 수 있습니다. 저장 충돌 시 Diff를 표시하고, 파일 교체가 실패하면 편집본을 유지하고 복구 사본을 남깁니다. 클립보드 이미지는 문서 옆 `assets/`에 PNG로 저장합니다.
- **변경 확인** — 외부 변경 기록에서 버전을 비교하고 편집본으로 되돌릴 수 있습니다. 시스템 Git이 설치된 저장소에서는 하단 **Git 변경**을 켜서 `HEAD` 대비 변경을 본문 왼쪽 여백에서 확인합니다.
- **탐색** — 폴더 트리, 파일명과 본문 통합 검색, 최근 문서·폴더, 이동 기록, 백링크·깨진 링크 검사를 지원합니다. 작업 폴더마다 문서를 최대 20개 탭으로 열고, 앱을 다시 열면 탭 목록·순서·활성 탭과 스크롤 위치를 복원합니다.
- **인쇄·내보내기** — 네이티브 인쇄와 PDF 출력, 로컬 이미지·Mermaid·KaTeX를 포함한 오프라인 단일 HTML 내보내기를 지원합니다.

문서 안의 스크립트는 제거합니다. 문서 링크와 로컬 이미지 접근은 작업 폴더 안으로 제한하며, 원격 이미지는 해당 문서에서 허용했을 때 Rust 프록시로 가져옵니다.

## 단축키

| 동작 | macOS | Windows |
|---|---|---|
| 파일·문서 검색 | `Cmd+K` | `Ctrl+K` |
| 문서에서 찾기 | `Cmd+F` | `Ctrl+F` |
| 문서에서 바꾸기 | `Cmd+Option+F` | `Ctrl+H` |
| 읽기·편집 전환 | `Cmd+E` | `Ctrl+E` |
| 읽던 위치를 외부 편집기에서 열기 | `Cmd+Shift+E` | `Ctrl+Shift+E` |
| 다음 탭 / 탭 닫기 | `Ctrl+Tab` / `Cmd+W` | `Ctrl+Tab` / `Ctrl+W` |
| 설정 | `Cmd+,` | `Ctrl+,` |

## 빌드

Rust와 `tauri-cli` 2를 사용합니다. macOS에는 Xcode 또는 Command Line Tools, Windows에는 MSVC Rust 도구 체인, C++ Build Tools와 WebView2가 필요합니다. UI는 정적 HTML/CSS/JS이며 Node/npm 설치 없이 빌드합니다. [Tauri 개발 환경](https://v2.tauri.app/start/prerequisites/)

```sh
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo tauri dev
```

macOS 앱·DMG와 Windows NSIS 설치기의 빌드 명령은 [배포 안내](docs/RELEASE.md)에 있습니다.

## 개발 문서

| 문서 | 내용 |
|---|---|
| [스펙](SPEC.md) | 제품 동작, IPC 계약, 단계별 수용 기준 |
| [인계](docs/HANDOFF.md) | 최신 검증 결과와 남은 플랫폼 검증 |
| [검증 절차](docs/VALIDATION.md) | Rust 테스트, 디버그 빌드, 수용 시험과 미리보기 |
| [로드맵](docs/ROADMAP.md) | 구현 범위, 배포 전 검증, 후속 개발 순서 |

## 라이선스

[MIT](LICENSE) · [내장 라이브러리 라이선스](ui/vendor/VENDOR.md)
