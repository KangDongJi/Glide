**B. Tauri 2 + 정적 HTML/CSS/JS 디렉터리를 권고합니다.** 현재 안에서 잘 선택한 부분은 Rust 백엔드와 시스템 WebView입니다. `md-viewer`는 P1부터 HTML 인쇄와 DOM 부분 갱신이 필요하고, P3의 ERD는 Mermaid가 만든 SVG를 조작합니다. Tauri 2는 이 설계와 기존 ERD 프로토타입을 살리면서, P4의 파일 연결·단일 인스턴스·설치기까지 같은 도구 체계에서 처리합니다. `build.frontendDist`에 `assets/`를 지정하면 Tauri가 디렉터리를 재귀적으로 실행 파일에 내장하므로 Node, npm, Vite가 필요 없습니다. [SPEC.md](</Users/kang/Library/Application Support/Claude/scratch-workspaces/8577a2a3-b218-4c22-9c67-5e7fb83d8b83/d2e3a91d-6ccb-47d0-a829-a9556419f927/scratch-2026-12-01-b6fbe8/SPEC.md>) · [Tauri 정적 자산 설정](https://v2.tauri.app/reference/config/#frontenddist) · [Tauri 배포](https://v2.tauri.app/distribute/)

이 권고에는 **빌드 명령에 대한 결정 한 가지**가 따릅니다. §0의 `cargo build` 한 줄이 *앱 실행 파일 생성*을 뜻하면 B에서도 Cargo feature에 `tauri/custom-protocol`을 연결해 유지할 수 있습니다. 반면 사용자에게 전달할 `.app`·DMG·Windows 설치기까지 만드는 표준 명령은 `cargo tauri build`입니다. A도 파일 연결이 등록된 설치기와 서명된 `.app`을 만들려면 별도 패키징 단계가 필요합니다. [Tauri CLI 빌드 구현](https://github.com/tauri-apps/tauri/blob/dev/crates/tauri-cli/src/interface/rust.rs) · [Tauri 배포 명령](https://v2.tauri.app/distribute/)

## 요구사항별 비교

| 요구사항 | A · tao + wry 직접 | B · Tauri 2 + 정적 파일 | C · egui / iced / GPUI | D · Electron |
|---|---|---|---|---|
| 커스텀 프로토콜과 로컬 이미지 | wry가 핸들러를 제공. UI 라우팅, MIME, 이미지 경로 검증, OS별 URL 처리는 직접 구현 | UI는 `frontendDist`로 해결. 이미지는 `convertFileSrc`와 범위 제한 asset protocol 또는 전용 Rust 핸들러 사용. 문서 기준 경로 해석과 루트 전환은 앱 책임 | Rust에서 파일을 읽고 디코딩해 표시. 프로토콜은 불필요하지만 경로 제한·이미지 배치·첨부 열기는 직접 구현 | `protocol.handle`과 Chromium 사용. 경로 제한은 직접 구현 |
| JS ↔ Rust IPC | `window.ipc.postMessage`와 `evaluate_script` 제공. 응답 연결·오류·이벤트 전달 규약은 직접 설계 | `invoke`로 명령·응답, 창별 이벤트로 외부 변경 통지. 정적 JS도 `window.__TAURI__` 사용 가능. `seq`·`baseHash`는 앱이 관리 | 같은 프로세스의 Rust 메시지로 처리. JS 브리지는 불필요 | main/preload/renderer IPC 제공. Rust 코어를 유지하면 바인딩 또는 별도 프로세스 연결 추가 |
| macOS Finder 열기와 파일 연결 | `tao::Event::Opened { urls }` 제공. `.app`의 문서 타입 선언과 초기 이벤트 보관은 직접 | `RunEvent::Opened { urls }`와 `bundle.fileAssociations` 제공. 콜드 스타트 대기열과 실행 중 문서 전환은 직접 | 번들 선언 필요. Finder 열기 이벤트 노출 여부는 선택한 툴킷·버전별 **확인 필요** | `open-file` 이벤트와 번들 문서 타입 설정 |
| Windows 파일 연결과 단일 인스턴스 | 설치기에 확장자 등록. 기존 프로세스 판별, named pipe, 경로 전달, 창 활성화 직접 | 설치기에 확장자 등록. 공식 플러그인이 기존 인스턴스에 `args`·`cwd` 전달. 상대 경로 해석, 창 활성화, 미저장 확인은 직접 | 설치기와 프로세스 간 전달을 별도 통합 | `requestSingleInstanceLock`과 `second-instance` 제공 |
| 파일·폴더 드래그앤드롭 | `with_drag_drop_handler` 제공 | `WindowEvent::DragDrop` 제공 | 툴킷의 파일 드롭 이벤트 사용. 폴더 경로 전달은 대상별 **확인 필요** | 파일 드롭 지원. 경로를 받아 main에 전달 |
| 아이콘·번들·설치기 | 기존 `.icns`·`.ico` 재사용. `cargo-packager` 등과 Windows 리소스·설치기 설정을 조합 | 기존 아이콘을 `bundle.icon`에 지정. `.app`·DMG, WiX MSI 또는 NSIS 설치기, 파일 연결을 설정으로 생성 | A와 유사. GUI 툴킷 외부의 패키징 도구 필요 | Forge 등 배포 도구가 지원 |
| 코드 서명·공증 | 패키저 또는 CI에 macOS Developer ID 서명·공증과 Windows Authenticode 서명 연결 | 번들러에 양 OS 서명 절차 연결 가능. 인증서·계정·키 관리와 CI 설정은 팀 책임 | A와 유사 | 배포 도구에 서명 절차 연결 가능 |
| 자동 업데이트 가능성 | 외부 업데이트 도구 선정, 검증·설치·배포 연동 필요 | 공식 updater 플러그인 제공. 업데이트 아티팩트 서명이 필수이고 키·배포 URL은 팀이 운영 | 외부 도구 또는 자체 연동 필요 | macOS·Windows용 `autoUpdater` 제공 |
| 보안 권한 모델 | IPC 출처, 허용 명령, 내비게이션, CSP, 경로 검증을 직접 구성 | 창·WebView별 capability, 플러그인 권한, CSP 제공. 자체 명령의 권한과 Rust 경로 검증은 명시적으로 설계 | WebView의 스크립트·IPC 경계가 사라짐. 파일 접근·외부 링크·입력 처리 정책은 직접 구현 | sandbox, context isolation, 제한된 preload API와 IPC 인자 검증 필요 |
| Mermaid·KaTeX·Monaco | 세 라이브러리 사용 가능. WebKit·WebView2 양쪽 검증 필요 | A와 같은 렌더링 조건. Mermaid SVG 조작, KaTeX, 편집기 어댑터 재사용 가능 | 순수 네이티브 화면에는 브라우저용 라이브러리를 그대로 붙일 수 없음. 대체 렌더러·편집기를 통합하거나 WebView 혼합 설계 필요 | Chromium에서 세 라이브러리 사용 가능 |
| 미니맵·인쇄·P5 HTML 내보내기 | DOM 복제와 인쇄 CSS 활용. 내보내기 자산 수집은 직접 | A와 동일. SPEC의 `sourcepos` 스크롤·ERD·내보내기 구조 유지 | 문서 레이아웃, 미니맵, 인쇄 페이지 분할, HTML 출력 경로에 각각 작업 발생 | DOM·CSS·Chromium 인쇄 활용 |
| 바이너리·배포 크기 | 시스템 WebView 공유. 셸 의존성을 최소화하기 쉬움 | 시스템 WebView 공유. A 대비 차이는 플러그인·릴리스 설정·내장 자산에 따라 달라 **실측 필요** | 브라우저 런타임은 불필요. 텍스트·그래픽 백엔드와 대체 렌더러를 포함한 크기는 **실측 필요** | Chromium과 Node 런타임을 함께 배포해 설치 크기 부담이 가장 큼 |
| 빌드 복잡도와 ‘npm 없음’ | 충족. 앱 컴파일은 단순하고 두 OS의 릴리스 절차가 복잡 | 충족. Cargo CLI와 정적 자산으로 개발·배포 가능. Tauri 설정과 capability 파일이 추가됨 | 충족. Cargo 중심이지만 그래픽 백엔드와 네이티브 배포 환경 필요 | 정적 UI와 사전 빌드 Electron을 수동 포장하면 npm 호출은 생략 가능. 통상 도구 체계는 Node 기반이며 Rust 단일 실행 파일 목표와 충돌 |

API와 배포 지원 범위의 근거는 다음 공식 문서입니다. [wry 프로토콜·IPC·드롭](https://docs.rs/wry/latest/wry/struct.WebViewBuilder.html) · [tao `Opened`](https://docs.rs/tao/latest/tao/event/enum.Event.html#variant.Opened) · [Tauri `Opened`와 초기 이벤트 처리](https://v2.tauri.app/learn/mobile-file-associations/#handling-opened-files) · [Tauri 드롭 이벤트](https://docs.rs/tauri/latest/tauri/enum.WindowEvent.html#variant.DragDrop) · [Tauri 단일 인스턴스](https://v2.tauri.app/plugin/single-instance/) · [macOS 서명·공증](https://v2.tauri.app/distribute/sign/macos/) · [Windows 서명](https://v2.tauri.app/distribute/sign/windows/) · [Tauri 업데이트 서명](https://v2.tauri.app/plugin/updater/) · [GPUI 렌더링 방식](https://gpui.rs/examples/) · [Electron 앱 이벤트](https://www.electronjs.org/docs/latest/api/app) · [Electron 패키징](https://www.electronjs.org/docs/latest/tutorial/application-distribution) · [Electron 업데이트](https://www.electronjs.org/docs/latest/api/auto-updater)

## 직접 구현량 추정

아래는 **데스크톱 Rust 경험자 1명이 두 OS에서 통합 검증하는 경우의 계획 추정**입니다. 비교 범위는 창·자산·IPC·OS 파일 열기부터 서명 가능한 설치기까지입니다. 모든 안에 공통인 Markdown 파싱, 감시, 저장 충돌, 인코딩 보존, SQL DDL 변환, 검색과 제품 UI 구현은 제외했습니다. 자동 업데이트 운영과 인증서 발급 대기 시간도 제외했습니다.

| 안 | 추가 작업량 추정 | 작업이 집중되는 곳 |
|---|---:|---|
| A | **3~6인주** | 프로토콜·IPC·권한 경계, Windows 인스턴스 전달, 두 OS의 패키징·회귀 검증 |
| B | **1~3인주** | 명령·권한·동적 이미지 범위, 열기 요청 대기열, 플러그인과 번들 설정, 실제 설치 검증 |
| C | **셸 3~6인주 + 문서 UI 대체에 수개월 가능** | 가장 큰 변수는 Mermaid ERD의 상호작용, 편집기, 인쇄까지 같은 사용자 경험으로 맞추는 범위. 툴킷 선정 전에는 **확인 필요** |
| D | **2~4인주** | Rust 코어 연결, preload 권한 경계, 패키징. npm 없는 수동 배포를 고집하면 추가 소요 |

B가 줄이는 비용은 주로 **P4 배포와 플랫폼 통합**입니다. 데이터 손실을 막는 저장 절차, 외부 변경 중 스크롤 유지, Mermaid 오류 격리, ERD 도구는 B에서도 제품 코드로 구현해야 합니다.

## 선택을 좌우하는 SPEC의 세부 사항

1. **Windows의 `named pipe`는 기능 요구와 구분해야 합니다.** Tauri 공식 플러그인의 현재 Windows 소스는 `WM_COPYDATA`로 두 번째 실행 정보를 전달합니다. §8의 완료 조건이 “기존 창에서 요청한 문서가 열린다”면 플러그인으로 충족합니다. named pipe 자체가 외부 호환 계약이라면 B에도 별도 구현이 필요하고 추정 이점이 줄어듭니다. 어느 쪽이든 최초 실행의 `argv`와 두 번째 실행의 `args`·`cwd`를 모두 처리해야 합니다. [플러그인 Windows 소스](https://github.com/tauri-apps/plugins-workspace/blob/v2/plugins/single-instance/src/platform_impl/windows.rs) · [콜백 인자](https://v2.tauri.app/plugin/single-instance/)
2. **로컬 이미지 접근권한은 현재 문서와 워크스페이스에 종속됩니다.** `docs/a.md`의 `../images/x.png`는 `docs/` 기준으로 해석한 뒤 최종 경로가 활성 루트 안에 있는지 Rust에서 검사해야 합니다. 사용자가 다른 폴더를 열면 이전 루트의 접근권한도 끝나야 합니다. B에서는 이 규칙을 작은 읽기 전용 이미지 핸들러에 두는 방식이 SPEC과 잘 맞습니다. A를 유지할 경우에도 §2.4의 URL 예시는 수정 대상입니다. wry의 Windows 매핑은 호스트를 반영하므로 `app://ui/...`에서 항상 `https://app.localhost/...`가 나오지는 않습니다. [Tauri asset protocol 범위](https://v2.tauri.app/security/asset-protocol/) · [wry 플랫폼별 URL 규칙](https://docs.rs/wry/latest/wry/struct.WebViewBuilder.html#method.with_custom_protocol)
3. **CDN 스크립트는 로컬 UI의 권한으로 실행됩니다.** Tauri capability를 설정해도 같은 페이지의 CDN 코드와 앱 코드는 같은 브리지를 사용합니다. 특히 `invoke_handler`에 등록한 자체 명령은 기본적으로 앱의 모든 창·WebView에서 호출할 수 있습니다. 저장·붙여넣기·내보내기는 Rust에서 대상을 제한하고, 필요한 자체 명령만 `AppManifest::commands`와 capability로 노출하는 설계가 적합합니다. P1~P3에서 CDN을 유지한다면 버전을 고정하고, P4에는 검증한 배포 파일과 KaTeX 폰트까지 내장해야 합니다. Monaco의 AMD 배포는 공식적으로 폐기 예정이므로 고정 버전의 worker·CSP 호환성은 양 OS에서 **확인 필요**입니다. [Tauri 자체 명령 권한](https://v2.tauri.app/security/capabilities/) · [Monaco AMD 지원 상태](https://github.com/microsoft/monaco-editor#installing) · [KaTeX 브라우저 자산](https://katex.org/docs/browser)
4. **오프라인 실행과 오프라인 설치는 크기 기준이 다릅니다.** P4의 오프라인 실행은 설치된 WebView2와 내장 자산으로 충족할 수 있습니다. 반면 §9.2의 Evergreen *bootstrapper*는 설치기에 넣어도 런타임을 내려받을 때 인터넷이 필요합니다. Tauri 문서의 설치기 추가 용량 예시는 `embedBootstrapper` 약 1.8MB, `offlineInstaller` 약 127MB입니다. 이는 `md-viewer` 실행 파일 크기가 아닙니다. ‘초경량’ 판정은 동일 자산·아키텍처·release 설정에서 **실행 파일, 설치기, 신규 런타임 다운로드**를 따로 재야 합니다. 이번 검토는 파일을 읽기만 했으며 빌드 크기와 실기기 동작은 **확인 필요**입니다. [Tauri WebView2 설치 방식 비교](https://v2.tauri.app/distribute/windows-installer/#webview2-installation-options)

## 최종 권고와 SPEC.md 변경 절

**B를 채택하는 편이 좋습니다.** A는 기술적으로 실현 가능하지만, md-viewer가 차별화되는 부분은 OS 이벤트 루프나 설치기보다 스트리밍 문서의 안정적인 표시·편집과 ERD입니다. B는 그쪽에 구현 시간을 더 배분하면서 Rust, 시스템 WebView, npm 없는 빌드라는 선택을 유지합니다.

| 바꿀 절 | 변경 내용 |
|---|---|
| **§0 목표** | 실행 파일 생성과 서명된 배포물 생성을 구분. Node/npm 없는 릴리스 명령을 `cargo tauri build`로 명시. `cargo build` 단독 실행도 요구하면 해당 Cargo feature 구성과 검증을 추가 |
| **§1.1~1.2 기술 스택** | 직접 사용하는 `tao`·`wry`를 `tauri`·`tauri-build`와 Windows용 `tauri-plugin-single-instance`로 교체. Monaco AMD 버전·폴백과 P4 사전 번들 CodeMirror 6, 폰트·worker 조달 방법 명시 |
| **§2.1~2.2 구조·스레드** | `tauri.conf.json`, `build.rs`, `capabilities/`, `frontendDist` 추가. `include_str!` 자산 목록과 직접 이벤트 루프를 Tauri 자산 내장·관리 상태·백그라운드 작업·창별 통지로 변경 |
| **§2.3~2.6 렌더링·프로토콜·IPC·보안** | 상대 이미지 URL 재작성, 활성 루트 검증, OS별 origin 규칙 명시. `postMessage`·`evaluate_script`를 명령 응답과 이벤트로 교체. `ready`, `seq`, `baseHash` 의미와 HTML 정리 규칙을 보존하고 capability와 CSP 명시 |
| **§3.5, §6.4~6.5 저장·미디어·인쇄** | 창 닫기·드롭·파일 연결에서 같은 미저장 확인 흐름 사용. 로컬 이미지와 외부 링크 경계 갱신. 양 OS에서 인쇄 대화상자와 PDF 결과 검증 |
| **§8 앱 수준 기능** | macOS `RunEvent::Opened`를 UI 준비 전에는 보관. Windows 첫 실행과 재실행 경로를 한 문서 열기 흐름으로 통합. named pipe 지정을 사용자 관점의 완료 조건으로 변경 |
| **§9.1~9.2 아이콘·배포** | 기존 아이콘을 `bundle.icon`에 연결. `bundle.fileAssociations`에 `.md`·`.markdown` 및 macOS 문서 타입 지정. Windows 기본 앱 선택, WebView2 설치 방식, macOS 서명·공증, Windows 서명 절차를 명시. 자동 업데이트는 향후 선택 사항으로 기록 |
| **§10, §11.2, §11.4 단계·확정 사항** | P1에 Finder 콜드·웜 스타트와 루트 밖 이미지 거부, P4에 두 번째 Windows 실행·기존 창의 미저장 문서·파일 연결·오프라인 실행·크기 측정을 완료 기준으로 추가. P4 CodeMirror 6 사전 번들 방침을 정적 자산 구성과 일치시킴 |