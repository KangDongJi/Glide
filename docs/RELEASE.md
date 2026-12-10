# 배포 안내

운영체제별 빌드 준비물은 [Tauri 개발 환경](https://v2.tauri.app/start/prerequisites/)을 참고한다. 정적 UI와 내장 라이브러리는 오프라인에서 로드한다. 원격 이미지와 선택 글꼴 내려받기에는 네트워크가 필요하다.

인증서, 서명 키, Apple 계정 자격 증명은 릴리스 환경에만 설정한다. 플랫폼별 검증 상태는 [인계 문서](HANDOFF.md)에 있다.

## 버전 번호

앱 버전은 `src-tauri/Cargo.toml`과 `src-tauri/tauri.conf.json`에 같은 값으로 둔다. SPEC의 v3.x는 스펙 문서의 판 번호이고 앱 버전과는 별개다.

- 첫 공개 릴리스 전까지는 `0.1.0`을 유지한다. 내부 개발 빌드는 이 번호로 구분하지 않는다.
- 아래 조건을 모두 채우면 `0.x`를 건너뛰고 바로 `1.0.0`으로 올린다.
  - macOS·Windows에서 [P01~P08](../SPEC.md#10-구현-단계와-완료-기준)과 [P09~P11](../SPEC.md#149-완료-기준)의 수용 기준을 충족한다. P04 지연 기준과 [인계 문서의 남은 검증](HANDOFF.md#남은-수용실기-검증)을 포함한다.
  - 두 OS의 서명된 릴리스 빌드(macOS는 공증 포함)로 설치·파일 연결·제거를 확인한다.
- 1.0.0 전이라도 설치본을 외부에 배포하게 되면 그때 `0.x`로 올려 빌드를 구분한다.
- 1.0.0 이후는 [유의적 버전](https://semver.org/lang/ko/)을 따른다. 버그 수정은 PATCH, 기능 추가는 MINOR, 세션·설정 형식처럼 호환되지 않는 변경은 MAJOR를 올린다.

## macOS

번들 설정은 최소 macOS 12.0, Hardened Runtime 사용, 번들 식별자 `dev.mdviewer.desktop`이다. 저장소 루트에서 실행한다.

```bash
(cd src-tauri && cargo tauri build --bundles app)      # 로컬 앱
(cd src-tauri && cargo tauri build --bundles app,dmg)  # 앱과 DMG
```

Apple Silicon용 DMG는 GitHub 릴리스에 `Glide-<버전>.dmg`로 올린다. 예를 들어 Tauri가 만든 `Glide_0.1.2_aarch64.dmg`는 `Glide-0.1.2.dmg`로 바꾸고, 지원 아키텍처는 릴리스 노트에 적는다.

기본 설정은 임시(ad-hoc) 서명(`signingIdentity: "-"`)이다. 배포할 DMG에는 `--no-sign`을 쓰지 않는다. 번들 서명이 빠진 앱은 내려받았을 때 "손상됨"으로 차단된다. 임시 서명 빌드는 아래 `codesign` 검증만 통과하고 `spctl`과 `stapler`는 실패한다. 받는 사람은 첫 실행이 차단된 뒤 **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**를 눌러야 한다.

정식 배포 빌드에서는 `APPLE_SIGNING_IDENTITY`가 기본 설정보다 우선한다. 여기에 Developer ID Application 인증서를 지정한다. Apple 공증 자격 증명은 `APPLE_ID`·`APPLE_PASSWORD`(앱 전용 암호)·`APPLE_TEAM_ID` 또는 `APPLE_API_KEY`·`APPLE_API_ISSUER`·`APPLE_API_KEY_PATH` 세트를 사용한다. [Tauri macOS 서명·공증 안내](https://v2.tauri.app/distribute/sign/macos/)

```bash
app=src-tauri/target/release/bundle/macos/Glide.app
codesign --verify --deep --strict --verbose=2 "$app"
spctl --assess --type execute --verbose "$app"
xcrun stapler validate "$app"
```

Gatekeeper가 켜진 새 환경에 DMG로 설치하고 앱 최초 실행, `.md`·`.markdown` 연결, 한글·공백 경로의 콜드·웜 열기를 확인한다.

## Windows

NSIS 기본 설치는 현재 사용자 범위이며 설치 UI는 한국어와 영어를 제공한다. 두 번째 실행은 인수를 기존 창으로 전달한다. `.md`·`.markdown` 파일 연결에는 `tauri.windows.conf.json`의 전용 ProgID `dev.mdviewer.desktop.Markdown`을 사용한다. 기본 앱은 사용자가 선택한다.

이전 Glide 설치본 위에 설치하면 실행 파일이 `md-viewer.exe`에서 `glide.exe`로 바뀐다. 설치 후 시작 메뉴·바탕 화면의 Glide 바로가기와 마크다운 파일 연결이 `glide.exe`를 열고 이전 세션이 복원되는지 확인한다. CLI 호출과 직접 만든 바로가기에서 이전 실행 파일 경로를 썼다면 새 경로로 바꾼다.

기존 `md-viewer` 또는 `MarkGlide` 설치본에서 전환할 때는 앱 데이터 삭제 옵션을 해제하고 이전 설치본을 제거한 뒤 Glide를 설치한다. NSIS의 설치 경로와 제거 등록 키는 제품 이름으로 구분되며, 기존 설정을 읽는 앱 데이터 경로는 같은 번들 식별자를 사용한다.

```powershell
Push-Location src-tauri
try {
    cargo tauri build --bundles nsis
} finally {
    Pop-Location
}
```

기본 설치기는 `embedBootstrapper`를 사용한다. WebView2가 없는 PC에서 인터넷 없이 최초 설치하려면 `offlineInstaller`로 덮어쓴 별도 NSIS 설치기를 빌드한다. 예를 들어 아래 JSON을 `src-tauri/tauri.offline.conf.json`에 저장한다.

```json
{
  "bundle": {
    "windows": {
      "webviewInstallMode": { "type": "offlineInstaller" }
    }
  }
}
```

```powershell
Push-Location src-tauri
try {
    cargo tauri build --bundles nsis --config tauri.offline.conf.json
} finally {
    Pop-Location
}
```

설치기는 `src-tauri/target/release/bundle/nsis/`에 생성된다. 배포 시 Authenticode 서명을 설정하고, 설치·업데이트·제거와 파일 연결 정리, 단일 인스턴스를 확인한다. [Tauri Windows 설치기 안내](https://v2.tauri.app/distribute/windows-installer/)

Windows x64 설치기는 GitHub 릴리스에 `Glide-<버전>.exe`로 올린다. `0.1.2`처럼 이전 이름을 찾는 설치본도 지원하는 기간에는 동일한 파일을 `Glide_<버전>_x64-setup.exe` 이름으로 함께 올리고, 릴리스 노트에 자동 다운로드 호환용이라고 표기한다.

최초 Windows 0.1.2 설치본에서 0.1.3을 자동으로 받으려면 0.1.3 릴리스에 `Glide_0.1.3_x64-setup.exe`를 함께 올린다. 0.1.2 보안 갱신은 같은 버전이므로 `Glide-0.1.2.exe`로 수동 설치한다.

릴리스 설치기에서 한글·공백 경로의 `.md` 콜드 시작과 `.markdown` 웜 시작을 확인한다. 두 번째 실행은 기존 창의 탭을 열고, 미저장 문서가 있으면 확인을 거친다. [남은 플랫폼 검증](HANDOFF.md#플랫폼-검증-범위)

## 앱 내 업데이트

기본 설치본은 공개 GitHub 릴리스와 프리릴리스에서 상위 버전의 설치 파일을 찾아 다운로드 폴더에 저장한다. GitHub 릴리스 자산의 SHA-256이 있는 파일을 사용한다. Windows x64의 `Glide-<버전>.exe`와 Apple Silicon의 `Glide-<버전>.dmg`를 우선하고, 이전 이름도 인식한다. 릴리스 태그에는 `v`를 붙인다. 사용자는 앱의 **다운로드 폴더 열기**로 파일을 찾아 설치한다.

앱 내 설치를 지원하는 빌드는 업데이터 공개 키를 포함한다. 이 빌드를 처음에는 수동으로 설치하고, 다음 정식 릴리스부터 **지금 업데이트**를 사용할 수 있다. 앱은 Glide의 공개 GitHub 정식 릴리스에서 `latest.json`을 읽는다.

1. Tauri 업데이터 공개 키를 릴리스 빌드의 `plugins.updater.pubkey`에 넣고 `bundle.createUpdaterArtifacts`를 `true`로 설정한다. 아래와 같은 JSON을 준비해 `cargo tauri build --bundles nsis --config <설정 파일>`(Windows) 또는 `cargo tauri build --bundles app,dmg --config <설정 파일>`(macOS)로 빌드한다. 공개 키에는 Tauri가 생성한 파일의 내용을 넣는다.

   ```json
   {
     "bundle": { "createUpdaterArtifacts": true },
     "plugins": { "updater": { "pubkey": "업데이터 공개 키 내용" } }
   }
   ```

2. 빌드 환경에 같은 키 쌍의 `TAURI_SIGNING_PRIVATE_KEY`와, 암호를 설정했다면 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`를 지정한다. Windows NSIS `.exe`, macOS `.app.tar.gz` 및 각 `.sig`를 해당 릴리스에 올린다. 배포 대상별 설치 파일과 서명이 모두 준비되면 `latest.json`을 같은 릴리스에 첨부하고 공개한다. 매니페스트의 `version`은 앱 버전과 일치해야 한다. `platforms`에는 `windows-x86_64`, `darwin-aarch64`처럼 실제 배포한 대상의 HTTPS 파일 주소와 `.sig` 내용만 넣는다. [Tauri 업데이트 서명과 매니페스트 형식](https://v2.tauri.app/plugin/updater/)
3. 이전 업데이터 지원 버전에서 새 정식 릴리스 확인, 다운로드, 미저장 문서를 취소한 뒤 다시 설치, 재실행, 버전 변경 및 완료 안내를 확인한다. 확인 주기와 오프라인 복귀는 [개발 검증 절차](VALIDATION.md#앱-내-업데이트)를 참고한다.
