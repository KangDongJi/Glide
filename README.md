# Glide

<img src="packaging/icon/icon-256.png" width="96" alt="Glide 아이콘" align="right">

**로컬 기술 문서를 읽고 편집하는 macOS·Windows용 Markdown 앱**

Glide는 README, 설계 문서, 아키텍처 결정 기록(ADR), AI 에이전트가 작성한 작업 계획을 프로젝트 폴더에서 열어 보는 뷰어이자 편집기입니다. 표·코드·수식·다이어그램이 들어 있는 문서를 읽다가 같은 앱에서 Markdown 원문을 수정할 수 있습니다. 다른 편집기나 에이전트가 열린 파일을 바꾸면 보던 문단을 기준으로 화면을 갱신합니다.

## 다운로드

Glide **0.1.2 프리릴리스**입니다. [릴리스 노트와 SHA-256 체크섬](https://github.com/KangDongJi/Glide/releases/tag/v0.1.2)

| OS | 설치 파일 |
|---|---|
| macOS 12 이상 · Apple Silicon | [Glide-0.1.2.dmg](https://github.com/KangDongJi/Glide/releases/download/v0.1.2/Glide-0.1.2.dmg) · 6.87 MiB |
| Windows x64 | [Glide-0.1.2.exe](https://github.com/KangDongJi/Glide/releases/download/v0.1.2/Glide-0.1.2.exe) · 6.96 MiB |

- **macOS**에서는 DMG를 열고 `Glide.app`을 **응용 프로그램** 폴더로 복사합니다. Developer ID 서명과 Apple 공증이 적용되기 전의 빌드라 처음 열 때 차단되면 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**를 누릅니다.
- **Windows**에서는 EXE 파일을 열어 설치합니다. Authenticode 미서명 설치기이므로 SmartScreen 경고가 표시될 수 있습니다.

0.1.1 사용자는 위 설치 파일로 업데이트합니다. 0.1.2부터는 새 버전의 설치 파일을 다운로드 폴더에 받아 완료 알림을 표시합니다.

## 처음 사용하기

1. **폴더 열기**로 프로젝트 폴더를 선택합니다. `.md`나 `.markdown` 파일을 단독으로 열거나 창에 끌어 놓을 수도 있습니다.
2. 왼쪽 트리에서 문서를 탭으로 열거나 **검색**(`Cmd/Ctrl+K`)으로 파일 이름과 본문을 찾습니다. 긴 문서는 오른쪽 목차와 미니맵으로 섹션을 이동합니다.
3. 상단 **읽기**와 **편집**을 눌러 화면을 전환합니다. 편집을 마치면 `Cmd/Ctrl+S`로 원본 파일에 저장합니다.
4. 다른 도구가 파일을 수정한 경우 본문에서 바뀐 부분을 확인합니다. 여러 차례의 저장을 비교하려면 **보기 → 변경 기록**을 엽니다.

## 주요 기능

### 기술 문서 읽기와 탐색

- **Markdown 렌더링.** GitHub Flavored Markdown(GFM)의 표·작업 목록, 코드 구문 강조, KaTeX 수식, Mermaid 다이어그램을 표시합니다. YAML frontmatter는 제목 위의 **문서 정보**에서 읽을 수 있습니다.
- **다이어그램 탐색.** Mermaid 도형을 확대하거나 이동할 수 있습니다. 플로차트에서는 노드를 검색하고 상류·하류 연결을 살펴볼 수 있으며, SQL DDL로 테이블과 관계를 보여 주는 ERD도 그릴 수 있습니다.
- **폴더와 문서 탐색.** 작업 폴더 안의 파일명과 본문을 검색하고, 백링크로 현재 문서를 참조하는 다른 문서를 찾거나 깨진 링크를 검사합니다. 목차에서 제목으로 이동하고 섹션을 접거나 원문·앵커 링크를 복사할 수 있습니다.
- **탭과 읽기 환경.** 최대 20개 문서를 열어 비교할 수 있고, 폴더를 다시 열면 탭 순서·활성 탭·읽던 위치를 복원합니다. 본문 글꼴과 폭, 테마, 미니맵 표시 여부를 조절할 수 있습니다.

### 편집과 변경 검토

- **라이브 프리뷰와 원문 편집.** 상단 **편집** 버튼이나 `Cmd/Ctrl+E`로 편집 모드에 들어갑니다. CodeMirror 6 라이브 프리뷰는 커서가 닿은 요소에 Markdown 기호를 보여 주고 나머지 요소에는 서식을 적용해 표시합니다. 원문 편집과 미리보기 분할도 지원합니다. 라이브 프리뷰를 끄면 `F2`로 읽기 화면의 블록을 직접 편집할 수 있습니다.
- **간단한 수정.** 읽기 화면에서 저장된 문서의 체크박스를 클릭하거나 `Space`로 토글할 수 있습니다. 편집할 때 클립보드 이미지를 붙여 넣으면 문서 옆 `assets/`에 PNG로 저장합니다. 외부 편집기를 선택하면 읽던 문단이나 커서 위치를 해당 편집기에서 열 수 있습니다.
- **외부 변경과 Git 비교.** 외부에서 저장된 변경을 감지해 읽던 위치를 유지하며 본문에 변경 지점을 표시합니다. **변경 기록**에서 두 시점의 차이를 비교하거나 이전 내용을 편집기에 불러올 수 있습니다. 기록은 열린 문서 세션에 보관합니다. Git 저장소에서는 하단 **Git 변경**을 켜서 현재 파일과 `HEAD`의 차이를 볼 수 있습니다.
- **인코딩과 저장 충돌.** UTF-8·CP949를 감지하고 저장할 때 원본 인코딩과 개행을 보존합니다. BOM이 있는 UTF-16은 기본적으로 읽기 전용으로 엽니다. 편집 중 외부 변경이 생기면 편집본과 디스크본을 비교할 수 있고, 파일 교체에 실패하면 편집본을 유지하고 복구 사본을 남깁니다.

### 인쇄와 오프라인 사용

- **출력과 공유.** 인쇄 대화상자에서 출력하거나 PDF로 저장할 수 있습니다. 로컬 이미지·Mermaid·KaTeX가 포함된 단일 HTML로 내보내면 앱 없이 브라우저에서 오프라인으로 열 수 있습니다.
- **로컬 파일 처리.** 렌더링·편집에 쓰는 라이브러리를 앱에 내장합니다. 문서 안의 스크립트는 실행하지 않으며, 문서 링크와 로컬 이미지 접근은 작업 폴더 안으로 제한합니다. 원격 이미지는 해당 문서에서 허용했을 때 가져옵니다.

## 단축키

| 동작 | macOS | Windows |
|---|---|---|
| 파일 열기 | `Cmd+O` | `Ctrl+O` |
| 폴더 열기 | `Cmd+Shift+O` | `Ctrl+Shift+O` |
| 파일·문서 검색 | `Cmd+K` | `Ctrl+K` |
| 문서에서 찾기 | `Cmd+F` | `Ctrl+F` |
| 문서에서 바꾸기 | `Cmd+Option+F` | `Ctrl+H` |
| 읽기·편집 전환 | `Cmd+E` | `Ctrl+E` |
| 저장 | `Cmd+S` | `Ctrl+S` |
| 읽던 위치를 외부 편집기에서 열기 | `Cmd+Shift+E` | `Ctrl+Shift+E` |
| 다음 탭 / 탭 닫기 | `Ctrl+Tab` / `Cmd+W` | `Ctrl+Tab` / `Ctrl+W` |
| 인쇄 | `Cmd+P` | `Ctrl+P` |
| 설정 | `Cmd+,` | `Ctrl+,` |

## 소스에서 실행하기

Rust와 `tauri-cli` 2를 사용합니다. macOS에는 Xcode 또는 Command Line Tools, Windows에는 MSVC Rust 도구 체인, C++ Build Tools와 WebView2가 필요합니다. UI는 정적 HTML/CSS/JS이며 Node/npm 설치 없이 빌드합니다. [Tauri 개발 환경](https://v2.tauri.app/start/prerequisites/)

```sh
cargo install tauri-cli --version "^2" --locked
cd src-tauri
cargo tauri dev
```

Rust는 Markdown 렌더링과 파일 감시·검색·저장을 담당하고, `ui/`의 정적 HTML/CSS/JS가 문서 화면과 편집기를 제공합니다.

## 개발 문서

| 문서 | 내용 |
|---|---|
| [스펙](SPEC.md) | 제품 동작, IPC 계약, 단계별 수용 기준 |
| [인계](docs/HANDOFF.md) | 최신 검증 결과와 남은 플랫폼 검증 |
| [검증 절차](docs/VALIDATION.md) | Rust 테스트, 디버그 빌드, 수용 시험과 미리보기 |
| [로드맵](docs/ROADMAP.md) | 구현 범위, 배포 전 검증, 후속 개발 순서 |
| [배포 안내](docs/RELEASE.md) | macOS DMG와 Windows NSIS 설치기 빌드 및 서명 |

## 라이선스

[MIT](LICENSE) · [내장 라이브러리 라이선스](ui/vendor/VENDOR.md)
