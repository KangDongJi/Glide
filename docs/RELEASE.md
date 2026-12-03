# 배포·서명·공증·설치기 안내 (SPEC §9)

이 문서는 `md-viewer`의 macOS·Windows 배포 빌드 설정과 서명·공증 절차를 정리한다.
**실제 인증서·서명 키·Apple ID 자격 증명은 저장소에 커밋하지 않으며**, 릴리스 시점에 환경 변수로만 주입한다.

---

## 1. 공통 빌드 전제 (Node/npm 미사용)

- 모든 UI 자산(`ui/`, `ui/vendor/`)이 실행 파일에 내장되어 **오프라인 실행을 보장**한다(원격 이미지 제외, SPEC §9.3).
- `tauri-cli`는 Rust 도구로만 설치한다: `cargo install tauri-cli --version "^2" --locked`.
- 아이콘은 커밋된 `src-tauri/icons/`를 그대로 사용한다(`packaging/icon/build-icons.sh`는 원본 SVG 변경 시에만 실행).
- 파일 연결(`src-tauri/tauri.conf.json` → `bundle.fileAssociations`): `.md`, `.markdown` (`text/markdown`, role `Editor`).

---

## 2. macOS 배포 (`.app` / `.dmg`)

### 2.1 설정 (`src-tauri/tauri.conf.json`)
- `bundle.macOS.minimumSystemVersion`: `"12.0"`
- `bundle.macOS.hardenedRuntime`: `true`
- 번들 식별자: `dev.mdviewer.desktop`

### 2.2 개인용(미서명) 로컬 빌드
```bash
cd src-tauri
cargo tauri build --bundles app
# 산출물: src-tauri/target/release/bundle/macos/md-viewer.app
```

### 2.3 Developer ID 서명·공증·스테이플 (배포 시, 자격 증명 필요)
실제 배포 시 아래 환경 변수를 설정하고 `cargo tauri build --bundles app,dmg`를 실행한다.

| 환경 변수 | 용도 |
|---|---|
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: <이름> (<팀ID>)` |
| `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` | 또는 `APPLE_API_KEY`·`APPLE_API_ISSUER`·`APPLE_API_KEY_PATH` (`notarytool` 공증용) |

수동 확인 명령:
```bash
codesign --verify --deep --strict --verbose=2 src-tauri/target/release/bundle/macos/md-viewer.app
spctl --assess --type execute --verbose src-tauri/target/release/bundle/macos/md-viewer.app
xcrun stapler validate src-tauri/target/release/bundle/macos/md-viewer.app
```
- **깨끗한 Mac 첫 실행 검증(§10 P07 ⑦)**: 서명·공증·스테이플 완료 후 Gatekeeper가 켜진 Mac에서 `.dmg`로 설치해 `.md`/`.markdown` 더블클릭(콜드·웜 스타트) 및 Markdown UTI(`net.daringfireball.markdown`) 인식을 확인한다.

---

## 3. Windows 배포 (NSIS 설치기)

### 3.1 설정 (`src-tauri/tauri.conf.json`)
- `bundle.windows.webviewInstallMode`: `{"type": "embedBootstrapper"}` (약 +1.8MB, WebView2가 이미 설치된 Windows 11 및 대부분의 Windows 10에서는 추가 다운로드 없음).
- `bundle.windows.nsis`: `installMode: "currentUser"`, `languages: ["Korean", "English"]` — 일반 사용자 계정에서 관리자 권한 없이 설치·제거하며, 제거 시 자기가 등록한 `.md`/`.markdown` ProgID만 정리한다.
- 단일 인스턴스(`tauri-plugin-single-instance`): `#[cfg(windows)]` 첫 플러그인으로 등록되어 두 번째 실행의 `args`·`cwd`를 기존 창에 전달하고 포커스를 복원한다.

### 3.2 기본 NSIS 빌드 (Windows 환경)
```powershell
cd src-tauri
cargo tauri build --bundles nsis
```

### 3.3 폐쇄망(오프라인 최초 설치) 변형 빌드
기본 릴리스 산출물이 아니라 별도 요청 시에만 생성한다(SPEC §9.3, 약 +127MB):
```powershell
cargo tauri build --bundles nsis --config '{"bundle":{"windows":{"webviewInstallMode":{"type":"offlineInstaller"}}}}'
```

### 3.4 Authenticode 서명 및 SmartScreen 안내
- 배포 시 코드 서명 인증서로 `signtool` 또는 Tauri `bundle.windows.certificateThumbprint`·`timestampUrl`을 설정해 서명한다.
- **미서명 빌드 주의**: Authenticode 서명이 없는 설치기는 Windows SmartScreen 경고가 표시된다.

---

## 4. 크기 실측 기록 (SPEC §10 P07 ⑥, §13 #12)

macOS 릴리스 빌드(`cargo tauri build --bundles app`, Apple Silicon, `opt-level = "z"`, `lto = true`, `strip = true`, 미서명) 실측 결과:

| 산출물 | 실측 크기 | 비고 |
|---|---|---|
| 릴리스 실행 파일 (`target/release/md-viewer`) | **7.71 MiB** (`8,088,944 B`) | `ui/` 및 `ui/vendor/`(Mermaid·KaTeX+폰트·highlight.js·CM6·svg-pan-zoom) 전체 내장 |
| macOS `.app` 번들 (`md-viewer.app`) | **8.43 MiB** (디스크 `8,632 KiB`) | 아이콘·`Info.plist` 포함 (미서명) |
| macOS 압축 배포본 (`.app.tar.gz`) | **5.25 MiB** (`5,501,719 B`) | 네트워크 전송 크기 참고치 |
| Windows NSIS 설치기 (`embedBootstrapper`) | *(Windows 실기 미측정)* | 런타임 부트스트래퍼 약 +1.8MB (SPEC §9.3) |
