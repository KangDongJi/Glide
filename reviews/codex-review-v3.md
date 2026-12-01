**Tauri 2 전환은 타당합니다. P1a는 조건부 착수로 판정합니다.** v3에서 가장 먼저 고칠 부분은 Windows 웜 스타트의 단계 배정, `app_ready`의 이중 전달 규약, 루트 밖 파일 열기를 승인하는 주체입니다. 데이터 보존 측면에서 가장 중요한 오류는 §6.1.2의 “교체 직전 외부 쓰기도 다음 감시 이벤트에서 충돌로 감지된다”는 보장입니다. 외부 버전이 이미 덮어써졌다면 감시자가 그 내용을 복원할 수 없습니다.

파일은 수정하지 않았습니다. 아래에서 **해결**은 이전 지적에 대해 스펙이 구현 가능한 규칙을 제시했다는 뜻입니다. 저장소에는 아직 제품용 `src-tauri/`와 `ui/`가 없어 양 OS 빌드, 파일 연결, WebView 실행 결과는 **확인 필요**입니다. [SPEC.md](</Users/kang/Library/Application Support/Claude/scratch-workspaces/8577a2a3-b218-4c22-9c67-5e7fb83d8b83/d2e3a91d-6ccb-47d0-a829-a9556419f927/scratch-2026-12-01-b6fbe8/SPEC.md>) · [이전 스펙 검토](</Users/kang/Library/Application Support/Claude/scratch-workspaces/8577a2a3-b218-4c22-9c67-5e7fb83d8b83/d2e3a91d-6ccb-47d0-a829-a9556419f927/scratch-2026-12-01-b6fbe8/reviews/codex-review.md>) · [이전 스택 검토](</Users/kang/Library/Application Support/Claude/scratch-workspaces/8577a2a3-b218-4c22-9c67-5e7fb83d8b83/d2e3a91d-6ccb-47d0-a829-a9556419f927/scratch-2026-12-01-b6fbe8/reviews/codex-stack-review.md>)

## 1. 이전 검토 반영 여부

### 아키텍처·보안·렌더링

| 이전 지적 요약 | v3 위치 | 판정 | 남은 문제 |
|---|---|---|---|
| Windows URL 변환과 UI·이미지 접근 규칙 불일치 | §2.4, §2.6.2, §13-6 | 부분 | 번들 UI와 이미지의 기본 URL은 바로잡았다. 개발 서버 URL, Windows에서 핸들러가 받는 URI, HTTPS 선택과 CSP의 조합이 표에서 빠졌다. |
| IPC 발신 URI로 메인 프레임을 식별하고 탐색을 넓게 허용 | §2.6.1, §2.6.4 | 부분 | 프레임·새 창 차단 방침은 명확하다. 네이티브 탐색 훅과 실제 진입 URL `/`가 빠졌다. `main` 창 capability만으로 그 안의 모든 문서 출처를 구별할 수 없다. |
| Mermaid 11.4.1 및 권한 있는 UI에서의 범용 렌더링 | §1.2, §2.6.4, §13-3 | 부분 | 제품 사용 금지와 `strict`는 반영했다. 제품 버전은 미정이고 프로토타입 8행은 여전히 11.4.1이다. 해당 공지의 11.x 수정판은 **11.10.0**이다. 반환 SVG의 정화와 렌더링 도중의 DOM 접근은 별개다. [Mermaid 공식 공지](https://github.com/mermaid-js/mermaid/security/advisories/GHSA-7rqq-prvp-x9jh) |
| CDN 스크립트가 UI 권한으로 실행되고 후처리 DOM이 정화 경계를 벗어남 | §1.2, §2.3~2.6 | 부분 | 제품 CDN 제거, 자원 분리, frontmatter의 `textContent` 처리는 해결했다. 원격 이미지 허용 경로와 파일명·도표 후처리의 최종 DOM 계약이 남았다. |
| 기존 파일·신규 생성·대화상자·루트 전환에 동일한 `canonicalize` 적용 | §2.4, §2.6.3 | 부분 | 기존 파일과 신규 부모 검사, `create_new`, junction 정책은 해결했다. `open_doc(path)`에서 Rust가 **어떤 경로를 사용자가 승인했는지** 판별하는 수단이 없다. |
| comrak 최소 버전·필드·정화 후 출력이 불명확 | §2.3, §2.6.4, §4.1, §13-1 | 부분 | 골든 테스트 위치와 출력 대상은 명시했다. 0.35.0과 1.2.0은 헤더와 raw HTML 옵션 이름이 모두 다르다. |
| YAML 파서 선정과 입력 제한 부족 | §1.1, §4.2, §13-2 | 부분 | 기존 후보 제외, 64KB·깊이 16·500항목·본문 폴백은 반영했다. 채택 버전과 파싱 도중 한도 적용 방식은 미정이다. `yaml-rust2`는 상류가 기본 유지보수 대상으로 명시한다. [상류 유지보수 방침](https://github.com/Ethiraric/yaml-rust2#yaml-rust2) · [기존 후보의 RustSec 공지](https://rustsec.org/advisories/RUSTSEC-2025-0068.html) |
| Finder 초기 요청·복수 파일·세션 복원·드롭 순서 불명확 | §6.4, §8.1 | 부분 | 명시적 열기 우선, 첫 파일 활성화, 나머지 대기 정책은 해결했다. 준비 전 요청을 응답과 이벤트 중 어디로 전달하는지가 충돌한다. |

### 문서 상태·저장·성능

| 이전 지적 요약 | v3 위치 | 판정 | 남은 문제 |
|---|---|---|---|
| YAML 제거로 원문 줄 번호가 틀어지고 앞쪽 삽입 후 스크롤이 이동 | §2.3, §5.3~5.4, §10 P1b | 해결 | 전체 원문 파싱, 이전→새 줄 대응, 블록 내 위치, 삭제 시 이웃 블록 규칙을 갖췄다. P1b 시험 문구도 삭제 시의 기대값에 맞추면 된다. |
| 늦은 응답이 다른 문서·최신 편집의 dirty 상태를 지움 | §2.5, §2.7, §6.1 | 부분 | `docId`와 `savedRev` 비교는 맞다. 전역 이벤트까지 적용한 `docId` 규칙, 빠진 `reqId`, Rust가 최신 dirty 상태를 아는 시점은 미정이다. |
| 해시 확인 후 교체 경쟁, 권한 손실, 자기 저장 오인 | §6.1~6.2, §10 P2 | 부분 | 직렬화·고유 임시 파일·재검사·복구 사본을 도입했다. 마지막 경쟁의 검출 보장은 성립하지 않고 Windows 부분 실패와 재시도 절차가 빠졌다. |
| CP949 오판·표현 불가 문자·혼합 개행의 조용한 손실 | §6.3, §10 P2 | 부분 | 추정 상태 표시, 표현 불가 시 중단, 개행 통일 확인은 해결했다. 무편집 혼합 개행의 바이트 보존과 UTF-16 쓰기 경로가 남았다. |
| 감시 이벤트를 완성된 파일 버전으로 취급 | §5.2, §6.2 | 부분 | 재읽기·재시도·필터·재스캔은 반영했다. 일시적인 0바이트 파일도 정상 읽기에 성공하며, 저장 후 2초 안에 외부가 같은 해시로 되돌린 경우도 놓칠 수 있다. |
| 렌더 대기열 폭주, 미니맵 ID 중복, 성능 기준 부족 | §2.2~2.3, §3.3, §10 P3a | 부분 | 최신 대기 요청 하나, SVG 재사용, 숨은 미니맵 생략, 대형 문서 전환, 지연 목표가 생겼다. 메모리 예산과 측정 환경은 없다. |
| EOF에 가짜 닫는 펜스를 붙이는 보정이 무효 | §5.2 | 해결 | 보정을 삭제하고 작성 중 마지막 블록의 렌더링을 유예한다. |
| 이미지 IPC의 PNG/RGBA 혼동, 이름 충돌, 응답 시 커서 이동 | §1.1, §2.5, §6.4 | 부분 | 변환 방향·크기 한도·배타 생성·CM6 위치 매핑은 반영했다. 비동기 오류 후 기본 붙여넣기를 어떻게 이어갈지, 문서 전환 후 이미 생성된 이미지의 처리가 빠졌다. |
| 오프라인 전환, 편집기 이중 구현, 폰트·코드 펜스 제목 누락 | §1.2, §4.5, §10 P4 | 부분 | CM6 단일화, KaTeX 폰트 내장, AST에서 제목 읽기는 해결했다. `?bundle` 결과에 외부 import가 없는지, 미니맵 확장과 같은 CM6 모듈을 쓰는지는 **확인 필요**다. |

### ERD·배포·단계별 완료 기준

| 이전 지적 요약 | v3 위치 | 판정 | 남은 문제 |
|---|---|---|---|
| ERD 기본 예제에서 `NOT NULL`을 반대쪽 끝에 적용 | §4.7, §10 P3b | 해결 | 기본 예제의 “주문당 사용자 1명, 사용자당 주문 0건 이상”은 스펙과 프로토타입 모두 바로잡았다. nullable UNIQUE의 별도 오류는 아래에 적었다. |
| 복합 키·스키마·인용 식별자·미지원 DDL 손실 | §4.7 | 부분 | 순서 있는 열 집합, 단일 복합 관계, 원문 식별자, `Unsupported` 모델을 명시했다. 방언별 지원 구문과 생략된 참조 열 해석 범위는 더 정해야 한다. |
| 이름 정규화·화면 거리로 테이블과 선을 잘못 강조 | §4.7, §10 P3b | 부분 | DDL 모델의 ID와 모호할 때 강조 해제는 해결했다. 직접 입력한 `erDiagram`에서 같은 모델·ID를 만드는 경로는 없다. |
| 원문 숨김 시 그림 0폭, 좁은 화면에서 패널 복구 불가 | §3.1, §4.7 | 부분 | 프로토타입의 넓은 화면은 `1fr 260px`로 수정됐다. 820px 이하에서는 여전히 원문·상세를 모두 숨기며 다시 여는 수단이 없다. |
| 오류 후 이전 모델 잔류, 줌한 SVG 잘림·객체 URL 누수 | §4.4, §4.7, §10 P3a | 해결 | 현재 프로토타입에서 모델·선택·목록 초기화, 줌 전 SVG 보관, 객체 URL 해제를 확인했다. 외부 뷰어에서의 최종 출력은 **확인 필요**다. |
| 오프라인 실행·최초 설치 혼동, 사용자 데이터 위치 누락 | §9.3, §10 P4 | 해결 | 실행과 설치 변형을 분리하고 일반 계정 검증을 정했다. 설치 모드의 실제 JSON 표기는 아래처럼 고쳐야 한다. |
| Windows 확장자·열기 인수·재실행 전달 불명확 | §8.1, §9.2, §10 | 부분 | 두 확장자, 인용된 `%1`, `cwd`, 사용자 기본 앱 선택을 반영했다. P1a 웜 스타트와 P4 단일 인스턴스의 단계가 충돌한다. |
| Finder 검증보다 `.app`·문서 타입 구성이 늦음 | §9.2, §9.4, §10, §13-10 | 부분 | 개발 `.app`은 P1a로 이동했다. 최소 macOS·CPU와 실제 Markdown UTI 매핑은 미정이다. |
| 256px 아이콘 누락·불투명 모서리 | §9.1 | 해결 | 256px·1024px PNG가 모두 있으며 두 파일의 좌상단 알파가 0임을 읽어서 확인했다. Finder·Explorer 표시는 **확인 필요**다. |
| 아이콘 생성 도구·임시 디렉터리·실패 처리 불명확 | §9.1 | 해결 | 현재 스크립트는 `python3` 등 도구 검사, `mktemp -d`, 실패 시 종료, 생성 완료 후 복사를 사용한다. |
| P1 보안·리로드 시험이 너무 약함 | §10 P1a/P1b | 부분 | 앞쪽 삽입·삭제·교체·연속 쓰기·인쇄·루트 밖 거부를 넣었다. P1a에서 실제 명령 허용/거부, 새 창 차단, 정상 이미지 로드도 합격 조건이어야 한다. |
| P2 수동 편집 시험으로 저장 경쟁을 놓침 | §10 P2 | 부분 | 늦은 저장 응답·외부 쓰기·잠김·인코딩 사례를 넣었다. ⑤의 외부 버전 보존 보장이 §6.1 알고리즘보다 강하다. |
| P3 한 단계에 렌더·ERD가 섞이고 성공 예제만 검사 | §10 P3a/P3b | 해결 | 두 단계로 분리했고 오류 격리, 줌 후 출력, 지연, 복합 관계와 모호한 매핑의 기대값이 생겼다. |
| P4 오프라인 시험이 `<textarea>`만으로 통과 가능 | §9.3, §10 P4 | 해결 | 빈 캐시에서 Mermaid·폰트·강조기·실제 편집기를 각각 확인하며 설치·제거·크기도 따로 측정한다. |
| P5가 존재하지 않는 검색 인덱스를 재사용하고 내보내기 규칙이 없음 | §3.4, §10 P4/P5 | 부분 | 소유 단계, 1,000문서·100MB, 시간 목표와 단독 HTML 기준을 추가했다. 단어→문서·줄 인덱스로는 링크 대상→출처 관계를 얻을 수 없고 로컬 이미지 반출 정책도 없다. |

프로토타입과 아이콘 관련 판정은 현재 파일도 함께 확인한 결과다. [ERD 프로토타입](</Users/kang/Library/Application Support/Claude/scratch-workspaces/8577a2a3-b218-4c22-9c67-5e7fb83d8b83/d2e3a91d-6ccb-47d0-a829-a9556419f927/scratch-2026-12-01-b6fbe8/prototypes/erd-viewer.html>) · [아이콘 생성 스크립트](</Users/kang/Library/Application Support/Claude/scratch-workspaces/8577a2a3-b218-4c22-9c67-5e7fb83d8b83/d2e3a91d-6ccb-47d0-a829-a9556419f927/scratch-2026-12-01-b6fbe8/packaging/icon/build-icons.sh>)

### 스택 검토의 추가 권고

| 이전 지적 요약 | v3 위치 | 판정 | 남은 문제 |
|---|---|---|---|
| Tauri 2·정적 자산·npm 없는 빌드 채택 | §0, §1, §2.1 | 해결 | `build.frontendDist = "../ui"` 설계가 맞다. “Rust 도구만”에는 플랫폼 전제 도구를 명시해야 한다. [Tauri 개발 전제 조건](https://v2.tauri.app/start/prerequisites/) |
| 실행 파일 빌드와 배포물 생성을 구분하고 Cargo feature 연결 | §0, §2.1 | 부분 | 명령의 목적은 구분했다. 루트에 `Cargo.toml`이 없는 구조에서 일반 Cargo 명령의 실행 위치와 `custom-protocol = ["tauri/custom-protocol"]` 연결이 빠졌다. [Tauri CLI 빌드 구현](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/src/interface/rust.rs) |
| 이벤트 루프·자산·백그라운드 작업·창별 통지 전환 | §2.1~2.2 | 해결 | Tauri 런타임, `app.manage()`, `spawn_blocking`, `emit_to`로 역할이 배정됐다. |
| 로컬 이미지 범위, 자체 명령 권한, CDN 제거 | §1.2, §2.4~2.6 | 부분 | 이미지 전용 핸들러와 내장 정책은 반영했다. 실제 capability와 루트 전환 권한 계약이 남았다. |
| Windows named pipe 구현 요구를 사용자 동작으로 교체 | §1.1, §8.1 | 해결 | 첫 실행 인수와 재실행 `args`·`cwd`를 모두 대상으로 정했다. |
| 닫기·드롭·파일 연결의 미저장 확인 통합, 양 OS 인쇄 | §2.7, §6.4~6.5, §8.1 | 부분 | 인쇄·PDF 기준은 반영했다. 창 닫기에서 OS 종료를 보류하는 시점과 `Saving` 중 추가 편집에 대한 처리 규칙이 없다. |
| 아이콘·파일 연결·서명·업데이트·크기 측정 | §9, §10 P4 | 해결 | 업데이트는 범위 밖으로 정했고 서명·공증과 실행 파일·설치기·런타임 다운로드 측정을 구분했다. |
| P1의 두 OS 열기, P4 재실행·오프라인 검증 | §10, §11 | 부분 | 항목은 들어갔다. Windows 재실행에 필요한 최소 플러그인과 설치기를 P1a 범위로 옮겨야 한다. |

## 2. Tauri 2·comrak·Win32 사실 확인

| 검증 대상 | 판정과 정확한 계약 |
|---|---|
| `RunEvent::Opened` | **맞음.** `Opened { urls: Vec<url::Url> }`이다. 지원 대상 데스크톱 중에는 macOS에 있으며 Windows 공통 `match`에 그대로 쓰면 컴파일되지 않는다. macOS 분기를 `#[cfg(target_os = "macos")]`로 감싸고 `file:` URL을 `to_file_path()`로 변환한다. [Tauri `RunEvent` 정의](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/app.rs) |
| `bundle.fileAssociations` | **§9.2 예시의 필드는 모두 유효하다.** `ext`는 점 없는 확장자 배열이고 `"role":"Editor"`, `name`, `mimeType`, `description`도 유효하다. `description`은 Windows용이다. macOS에서 기존 UTI를 명시하려면 지원 버전의 `contentTypes: ["net.daringfireball.markdown"]`가 `LSItemContentTypes`에 대응한다. 최소 OS에서 imported declaration까지 필요한지는 **확인 필요**다. NSIS 기본 템플릿은 확장자별로 실행 파일과 `%1`을 각각 인용한다. [Tauri FileAssociation](https://v2.tauri.app/reference/config/#fileassociation) · [NSIS 템플릿](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi) · [Apple 문서 타입](https://developer.apple.com/documentation/uniformtypeidentifiers/defining-file-and-data-types-for-your-app) |
| `webviewInstallMode` | **값 이름은 맞고 §9.3 표기를 설정으로 복사하면 틀린다.** 정확한 형태는 `"bundle":{"windows":{"webviewInstallMode":{"type":"embedBootstrapper"}}}`다. 폐쇄망 변형은 `"type":"offlineInstaller"`다. Tauri 자체 기본값은 `downloadBootstrapper`이므로 제품 기본값을 명시해야 한다. +1.8MB/+127MB는 문서의 근사치다. [설정 스키마](https://v2.tauri.app/reference/config/#webviewinstallmode) · [공식 설치기 예시](https://v2.tauri.app/distribute/windows-installer/#offline-installer) |
| `tauri_build::AppManifest` | **API는 맞고 §2.6.1의 설명은 불완전하다.** `tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["app_ready", "open_doc"])))`가 공식 형태다. `commands`는 권한 정의를 생성한다. 구현은 `invoke_handler(generate_handler![…])`에 등록하고, capability에서 `allow-app-ready` 등으로 허용한다. 앱 ACL 없이 등록한 자체 명령은 기본적으로 로컬 창들에 허용된다. “목록 밖 호출 불가”는 유효한 앱 ACL과 실제 허용 권한 집합을 전제로 써야 한다. [공식 예시](https://v2.tauri.app/security/capabilities/) · [권한명 생성 소스](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-utils/src/acl/build.rs) |
| capability 파일 형식 | **`src-tauri/capabilities/main.json`은 맞다.** JSON과 TOML을 지원한다. 이 앱의 최소 예는 `{"identifier":"main","windows":["main"],"permissions":["allow-app-ready","allow-open-doc","core:event:allow-listen","core:event:allow-unlisten"]}`다. `$schema`는 선택이다. 여러 capability가 같은 창에 적용되면 권한이 합쳐지므로 최종 적용 집합을 검사해야 한다. [Capabilities](https://v2.tauri.app/security/capabilities/) · [Core event permissions](https://v2.tauri.app/reference/acl/core-permissions/#event) |
| `dialog`·`opener` 권한 | **JS API와 Rust 내부 사용을 구분해야 한다.** JS에서 필요한 경우 `dialog:allow-open`, `dialog:allow-save`, `dialog:allow-message`를 쓴다. 현재 `dialog:allow-ask`는 deprecated 별칭이다. Rust 자체 명령이 대화상자와 opener를 호출하는 설계라면 해당 플러그인 명령까지 JS에 직접 허용할 이유가 없다. [Dialog 권한표](https://v2.tauri.app/plugin/dialog/#permission-table) · [Opener](https://v2.tauri.app/plugin/opener/) |
| `connect-src ipc: http://ipc.localhost` | **맞음.** Tauri 2 공식 CSP 예시와 일치한다. `ipc:`와 Windows HTTP 주소를 함께 두는 것은 오류가 아니다. Windows에서 HTTPS를 선택하면 실제 IPC URL도 HTTPS가 되므로 그 값을 명시해 시험하는 편이 분명하다. CSP 표준상 HTTP source는 HTTPS로의 승격과도 일치하므로 “HTTPS를 켜면 반드시 IPC가 깨진다”는 판정 역시 틀리다. [Tauri CSP](https://v2.tauri.app/security/csp/) · [CSP 스킴 매칭](https://www.w3.org/TR/CSP3/#scheme-part-match) |
| Windows 기본 origin과 `mdlocal` URL | **§2.4의 번들 URL은 맞음.** 기본 `useHttpsScheme`은 `false`다. macOS에서는 `tauri://localhost/`, `mdlocal://localhost/…`, Windows에서는 `http://tauri.localhost/`, `http://mdlocal.localhost/…`다. Windows의 Wry 변환은 핸들러에 넘길 때 `mdlocal://localhost/…`로 되돌린다. 창 설정은 `app.windows[].useHttpsScheme`이다. §2.4의 `cfg`만으로는 같은 Windows 빌드의 HTTP/HTTPS 선택을 구별할 수 없다. [Tauri 창 설정](https://v2.tauri.app/reference/config/#usehttpsscheme) · [Tauri 기본 URL 소스](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/manager/mod.rs) · [Wry URI 변환](https://github.com/tauri-apps/wry/blob/dev/src/custom_protocol_workaround.rs) |
| `withGlobalTauri` | **맞음.** 전체 경로는 `app.withGlobalTauri`이고 기본값은 `false`다. `true`일 때 정적 JS에서 `window.__TAURI__.core.invoke` 등을 쓸 수 있다. 명령의 권한은 별도 ACL에서 정한다. [Tauri 설정](https://v2.tauri.app/reference/config/#withglobaltauri) · [JS core API](https://v2.tauri.app/reference/javascript/api/namespacecore/) |
| `tauri-plugin-single-instance` 콜백 | **§8.1은 두 전달값을 맞게 적었다.** 전체 콜백은 `FnMut(&AppHandle<R>, Vec<String>, String)`이며 순서는 `app, args, cwd`다. Windows 구현은 실행 파일 인수까지 전달하므로 파일 인수 파싱에서 `argv[0]`를 제외한다. 공식 지침대로 첫 플러그인으로 등록하고, 복원·포커스는 앱이 처리한다. [플러그인 지침](https://v2.tauri.app/plugin/single-instance/) · [Rust 시그니처](https://docs.rs/tauri-plugin-single-instance/latest/tauri_plugin_single_instance/fn.init.html) · [Windows 전달 소스](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/single-instance/src/platform_impl/windows.rs) |
| `WindowEvent::DragDrop` | **맞음.** 파일 열기의 정확한 분기는 `WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. })`다. `Enter`에도 경로가 있으므로 여기서 열면 드롭 전 동작한다. `dragDropEnabled` 기본값은 `true`이며 Windows HTML5 드롭과 네이티브 드롭의 사용 방식이 다르다. [WindowEvent](https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html#variant.DragDrop) · [DragDropEvent](https://docs.rs/tauri/latest/tauri/enum.DragDropEvent.html) · [창 설정](https://v2.tauri.app/reference/config/#dragdropenabled) |
| comrak 필드 | **§4.1은 1.2.0 기준으로 맞고 하한 0.35.0 기준으로 틀린다.** 0.35.0은 `extension.header_ids`, `render.unsafe_`다. 1.2.0은 `extension.header_id_prefix`, `render.r#unsafe`다. 표의 `table`, `tasklist`, `strikethrough`, `autolink`, `footnotes`, `alerts`, `math_dollars`, `front_matter_delimiter`, `render.sourcepos`는 1.2.0에 있다. 두 문자열 필드는 `Option<String>`이므로 Rust 대입문은 `Some("---".into())`, `Some("h-".into())`다. `#h-slug`를 생성 링크에도 쓰려면 1.2.0의 `header_id_prefix_in_href`도 설정한다. [0.35.0 소스](https://github.com/kivikakk/comrak/blob/v0.35.0/src/parser/mod.rs) · [1.2.0 Extension](https://docs.rs/comrak/1.2.0/comrak/options/struct.Extension.html) · [1.2.0 Render](https://docs.rs/comrak/1.2.0/comrak/options/struct.Render.html) |
| Windows `ReplaceFileW` | **기존 파일 덮어쓰기에는 타당하다.** 같은 볼륨에 있는 기존 대상과 교체 파일에 사용하며 DACL·생성 시각·일부 스트림 등 문서에 열거된 메타데이터를 보존한다. 새 문서·새 이름 생성은 별도 분기가 필요하다. `MoveFileExW(MOVEFILE_REPLACE_EXISTING)`에는 동일한 메타데이터 병합 보장이 없다. 특히 `ReplaceFileW` 오류 1176에서는 백업 인자 없이 호출한 경우 기존 이름이 사라질 수 있다. 원본·임시·백업 경로를 확인한 뒤 복구하고, 공유 위반 재시도마다 해시를 재확인해야 한다. [Microsoft `ReplaceFileW`](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-replacefilew) · [`MoveFileExW`](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw) |

## 3. 내부 모순과 구현에 미치는 영향

| 우선 단계 | 위치 | 모순·누락 | 필요한 결정 |
|---|---|---|---|
| **P1a** | §2.2, §2.5, §8.1 | “현재 `docId`와 다른 모든 응답 폐기”를 적용하면 첫 `open_doc`이 발급한 새 `docId`부터 버릴 수 있다. `app_ready`, `open://request`, `workspace://tree`에는 기존 문서가 없다. `reqId`도 공통 규칙에만 있고 명령 표에서는 빠진다. | 앱·워크스페이스·문서 범위별 페이로드를 정의한다. 새 문서 채택은 열기 `requestId`, 기존 문서 갱신은 `docId`와 버전으로 판정한다. `DocLoaded` 필드도 명시한다. |
| **P1a** | §2.5 193행, §8.1 547~553행 | `app_ready`는 대기 요청을 **반환하고 비우며**, §8.1은 준비 뒤 **이벤트로 보낸다**. 리스너 등록 시점에 따라 첫 파일이 사라지거나 두 번 열린다. | JS가 리스너 등록 완료 후 `app_ready`를 호출한다. Rust가 한 임계 구역에서 준비 상태 전환과 초기 큐 인출을 수행하고, 이후 요청만 이벤트로 보낸다. 초기 응답과 새 이벤트의 순서는 요청 ID로 맞춘다. |
| **P1a** | §2.5, §2.6.3, §6.4, §8.1 | 문서 링크와 OS·대화상자 입력이 같은 `open_doc(path)`로 합쳐진다. 루트 밖 경로를 자동으로 새 루트로 삼으면 문서 링크에도 루트 전환 권한이 생긴다. 폴더 드롭을 처리할 IPC 결과도 없다. | Rust가 OS·대화상자에서 받은 경로를 일회성 요청 ID에 결합한다. 문서 링크는 문서 기준으로 해석하고 현재 루트를 검사한다. 폴더 전환은 별도 요청 종류로 두고 성공 시 이전 grant·감시·대기 결과를 폐기한다. |
| **P1a** | §2.4, §2.6.2~2.6.4 | `index.html`만 허용한다는 규칙을 문자열로 구현하면 정상 첫 화면까지 막을 수 있다. Tauri는 기본 `index.html`을 번들 origin의 `/`로 줄인다. `cargo tauri dev`의 내장 개발 서버도 번들과 URL이 다르다. 또한 Tauri는 등록된 커스텀 프로토콜을 로컬 URL로 분류할 수 있다. | 개발·번들의 실제 진입 URL을 각각 명시하고 네이티브 `on_navigation`과 `on_new_window`에서 통제한다. `mdlocal`은 이미지 로드만 성공하고 문서 탐색·팝업으로는 열리지 않는지 각각 시험한다. [Tauri 진입 URL 소스](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri/src/manager/webview.rs) · [개발 서버 설정](https://v2.tauri.app/reference/config/#devurl) · [탐색·새 창 API](https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindowBuilder.html#method.on_new_window) · [로컬 URL 판정](https://docs.rs/tauri/latest/x86_64-pc-windows-msvc/src/tauri/webview/mod.rs.html) |
| **P1a** | §9.2, §10 606·611행, §11 | 탐색기 웜 스타트를 P1a에서 요구하지만 단일 인스턴스와 설치기는 P4다. 단독 `.exe` 생성만으로 NSIS 파일 연결을 검증할 수 없다. P1a의 문서 정화 시험도 실제 파이프라인이 들어오는 P1b보다 앞선다. | P1a에 일반 계정용 개발 NSIS 설치기와 최소 single-instance 콜백을 포함한다. P1a는 셸·자원·권한 경계, P1b는 실제 Markdown→정화→DOM 경로를 시험한다. 정상 첫 화면의 CSP 위반 0건과 의도적인 차단 시험의 기대 로그를 구분한다. |
| **P1b** | §5.3, §6.2, §10 P1b | 삭제된 앵커 블록을 “유지”할 수 없다. 또한 연속 변경 중 “최대 1초 간격 갱신”과 손상·잠김 시 “마지막 정상본 유지”는 같은 입력에서 동시에 보장할 수 없다. | 삭제 시 다음 블록, 없으면 이전 블록을 기대값으로 쓴다. 1초는 쓰기가 끝나고 정상본을 읽을 수 있게 된 시점부터 잰다. |
| **P2** | §2.5, §2.7, §6.1 | Rust는 `Clean`/`Dirty`로 리로드를 결정하지만 편집 직후 dirty 통지가 없고 미리보기는 120ms 뒤다. 성공한 저장은 `diskHash`만 갱신한다. 그 사이 추가 편집을 저장하면 앱 자신의 직전 저장과 충돌할 수 있다. `Saving` 중 창 닫기 규칙도 없다. | 첫 편집·저장 성공·추가 편집·취소의 소유자와 순서를 정한다. 성공한 바이트를 다음 편집 기준본으로 연결하고, 밀려난 저장 요청에도 종결 응답을 준다. `keepMine` 확인은 사용자가 실제로 본 디스크 해시에 결합한다. |
| **P2** | §6.1.1~6.2, §10 P2⑤ | 마지막 해시 검사 → 외부 쓰기 → 앱 교체 순이면 다음 감시자는 앱 바이트만 읽는다. UTF-8 편집 복구 사본으로는 사라진 외부 바이트를 되살릴 수 없다. | 검출 가능한 충돌과 마지막 경쟁의 보장 범위를 명시한다. 외부 버전 보존을 요구하면 기존 대상 백업을 포함하는 교체·복구 절차를 OS별로 설계하고 시험한다. “언제나 충돌 검출”은 현재 절차의 합격 조건에서 제거한다. |
| **P2** | §6.3 479~494행 | UTF-16LE/BE를 읽지만 저장 규칙은 UTF-8·CP949만 정의한다. `encoding_rs`의 UTF-16 출력 인코딩은 UTF-8이다. 혼합 개행 첫 저장 정규화와 무편집 바이트 동일 조건도 충돌한다. | 무편집 저장은 원본 바이트를 유지한다. 편집한 UTF-16은 endian·BOM을 보존해 명시적으로 인코딩하거나 읽기 전용으로 범위를 정한다. 혼합 개행 정규화 확인은 내용이 변한 저장에 적용한다. [encoding_rs 출력 인코딩](https://docs.rs/encoding_rs/latest/encoding_rs/struct.Encoding.html#method.output_encoding) |
| **P3a/P3b** | §2.3, §2.6.4, §4.4, §4.7, §10 | 원문 해시만으로 SVG를 캐시하면 테마 전환 후 이전 색상이 남을 수 있다. `input[…][checked]`를 필수 조건으로 읽으면 미체크 항목이 사라진다. P3b의 `UNIQUE FK` 기대값은 `NOT NULL`까지 가정한다. | 캐시 키에 테마·렌더 설정을 포함하고 `checked`는 선택 속성으로 둔다. nullable UNIQUE와 NOT NULL UNIQUE를 따로 시험한다. SQLite 일반 테이블에는 PK여도 NULL이 가능한 경우가 있다. [comrak 체크박스 출력](https://docs.rs/comrak/1.2.0/src/comrak/html.rs.html) · [Mermaid 관계 표기](https://mermaid.js.org/syntax/entityRelationshipDiagram.html#relationship-syntax) · [SQLite PK 규칙](https://www.sqlite.org/lang_createtable.html#the_primary_key) |
| **P4/P5** | §3.4, §10 612~614행 | 검색은 질의 때 `ignore` 순회한다고도, P4 메모리 역색인을 쓴다고도 적혀 있다. 단어 인덱스에는 상대 링크의 해석 대상이 없다. | 순회가 인덱스 구축인지 질의 실행인지 정하고, 백링크에는 정규화된 대상 경로·앵커·출처 위치를 저장한다. 단독 HTML의 로컬 이미지 포함·누락 동작도 정한다. |

## 구현 착수 가능 여부

**조건부 가능.** Tauri 2 셸을 선택한 결정은 유지할 수 있다. 아래 다섯 항목을 먼저 스펙에 반영하면 P1a의 성공·실패를 양 OS에서 일관되게 판정할 수 있다. comrak 고정은 P1b 전, Windows 저장·복구 보장 수정은 P2 전에 필요하다.

### P1a 전에 고칠 항목 Top 5

1. **열기 요청을 정확히 한 번 전달한다.** `app_ready` 초기 반환분과 이후 이벤트의 경계, 리스너 등록 순서, 요청 ID, 새 `DocLoaded` 채택 규칙을 §2.5와 §8.1에 하나로 명시한다.
2. **루트 밖 파일을 열 권한을 Rust가 소유한다.** OS·대화상자 경로는 일회성 요청에 결합하고, 문서 링크는 루트 안에서만 해석한다. 폴더 전환과 취소 시 기존 루트·grant의 결과도 정한다.
3. **실제 URL·CSP·탐색 정책을 고정한다.** Windows `useHttpsScheme` 값을 하나 선택하고 개발/번들 진입점, WebView가 보는 이미지 URL, 핸들러가 받는 URI를 적는다. 정상 이미지·첫 화면·IPC 성공과 루트 밖 이미지·새 창·최상위 `mdlocal` 탐색 거부를 함께 검증한다.
4. **빌드·권한 설정을 복사 가능한 최소 예제로 만든다.** Tauri 버전과 Cargo feature, 실행 위치, `identifier`, `frontendDist`, `app.withGlobalTauri`, `AppManifest`, `main` capability를 연결한다. P1a 시험에는 등록·허용한 명령의 성공과 **등록했지만 권한을 주지 않은 명령**의 거부를 모두 넣는다.
5. **파일 연결 시험에 필요한 산출물을 P1a로 옮긴다.** macOS 개발 `.app`, Windows 개발 NSIS, 첫 플러그인으로 등록한 single-instance, 객체형 `webviewInstallMode`를 명시한다. `.md`와 `.markdown` 각각에 대해 일반 사용자 계정에서 한글·공백 경로의 콜드·웜 열기를 확인하고, 웜 스타트에서는 기존 창이 요청을 정확히 한 번 받는지를 합격 조건으로 삼는다.