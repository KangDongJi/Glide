# 배포 안내

운영체제별 빌드 준비물은 [Tauri 개발 환경](https://v2.tauri.app/start/prerequisites/)을 참고한다. 이 프로젝트는 Rust와 `tauri-cli` 2를 사용하며, 정적 UI와 내장 라이브러리는 오프라인에서 로드한다. 문서의 원격 이미지는 네트워크가 필요하다.

인증서, 서명 키, Apple 계정 자격 증명은 릴리스 환경에만 설정한다. 플랫폼별 검증 상태는 [인계 문서](HANDOFF.md)에 있다.

## 버전 번호

앱 버전은 `src-tauri/Cargo.toml`과 `src-tauri/tauri.conf.json`에 같은 값으로 둔다. SPEC의 v3.x는 스펙 문서의 판 번호이고 앱 버전과는 별개다.

- 첫 공개 릴리스 전까지는 `0.1.0`을 유지한다. 내부 개발 빌드는 이 번호로 구분하지 않는다.
- 아래 조건을 모두 채우면 `0.x`를 건너뛰고 바로 `1.0.0`으로 올린다.
  - macOS·Windows에서 [수용 시험](../SPEC.md#10-구현-단계와-완료-기준)을 모두 통과한다. P04 지연 기준과 [남은 검증](../SPEC.md#13-남은-검증) 항목을 포함한다.
  - 두 OS의 서명된 릴리스 빌드(macOS는 공증 포함)로 설치·파일 연결·제거를 확인한다.
- 1.0.0 전이라도 설치본을 외부에 배포하게 되면 그때 `0.x`로 올려 빌드를 구분한다.
- 1.0.0 이후는 [유의적 버전](https://semver.org/lang/ko/)을 따른다. 버그 수정은 PATCH, 기능 추가는 MINOR, 세션·설정 형식처럼 호환되지 않는 변경은 MAJOR를 올린다.

## macOS

번들 설정은 최소 macOS 12.0, Hardened Runtime 사용, 번들 식별자 `dev.mdviewer.desktop`이다. 저장소 루트에서 실행한다.

```bash
(cd src-tauri && cargo tauri build --bundles app)      # 로컬 앱
(cd src-tauri && cargo tauri build --bundles app,dmg)  # 앱과 DMG
```

배포 빌드에서 `APPLE_SIGNING_IDENTITY`에 Developer ID Application 인증서를 지정한다. Apple 공증 자격 증명은 `APPLE_ID`·`APPLE_PASSWORD`(앱 전용 암호)·`APPLE_TEAM_ID` 또는 `APPLE_API_KEY`·`APPLE_API_ISSUER`·`APPLE_API_KEY_PATH` 세트를 사용한다. [Tauri macOS 서명·공증 안내](https://v2.tauri.app/distribute/sign/macos/)

```bash
app=src-tauri/target/release/bundle/macos/Glide.app
codesign --verify --deep --strict --verbose=2 "$app"
spctl --assess --type execute --verbose "$app"
xcrun stapler validate "$app"
```

Gatekeeper가 켜진 새 환경에 DMG로 설치하고 앱 최초 실행, `.md`·`.markdown` 연결, 한글·공백 경로의 콜드·웜 열기를 확인한다.

## Windows

NSIS 기본 설치는 현재 사용자 범위이며 설치 UI는 한국어와 영어를 제공한다. 두 번째 실행은 인수를 기존 창으로 전달한다. `.md`·`.markdown` 파일 연결에는 `tauri.windows.conf.json`의 전용 ProgID `dev.mdviewer.desktop.Markdown`을 사용한다. 기본 앱은 사용자가 선택한다.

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

P09~P11 통합 전 2026-12-03 x64 미서명 릴리스 실측은 `md-viewer.exe` 10.27 MiB, NSIS 설치기 6.09 MiB였다. 이전 설치·실행·제거 결과는 [인계 문서](HANDOFF.md#windows-재검증-2026-12-03)에 있다.

`main`의 P09~P11 통합본은 Windows 디버그 앱으로 확인했다. 통합본을 배포하기 전에 릴리스 설치기를 다시 만들고 설치·실행·제거, 파일 연결, 두 번째 실행의 탭 열기를 확인한다. macOS 서명·공증과 첫 설치는 플랫폼별 확인 항목이다. [현재 검증 범위](HANDOFF.md#플랫폼-검증-범위)
