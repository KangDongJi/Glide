# Glide 작업 규칙

작업 전 [인계 문서](docs/HANDOFF.md)와 [스펙](SPEC.md)을 읽는다. 구현은 스펙 절 번호를 근거로 한다. 동작을 바꿔야 하면 스펙을 먼저 고치고 커밋 본문에 변경 이유를 남긴다.

## 구현

- Rust(Tauri 2)와 `ui/`의 정적 HTML/CSS/JS를 사용한다. Node/npm은 사용하지 않는다. 외부 UI 라이브러리는 `ui/vendor/`에 넣고 [내장 라이브러리 목록](ui/vendor/VENDOR.md)에 출처·버전·SHA-256·라이선스를 기록한다.
- 파일 접근은 `src-tauri/src/paths.rs` 정책을 거치는 자체 명령으로만 처리한다. `tauri-plugin-fs`를 추가하지 않는다. JS가 직접 전달한 경로로 루트 밖 문서를 열 수 없으며, OS·대화상자 열기는 `open_queue`의 일회성 요청 ID를 사용한다.
- 새 IPC 명령은 `src-tauri/build.rs`의 `AppManifest`, `src-tauri/src/main.rs`의 `generate_handler!`, `src-tauri/capabilities/main.json`, `devtools/preview/mock-tauri.js` 네 곳에 등록한다. 새 UI 이벤트도 미리보기에 반영한다. 권한 거부 시험용 `debug_unpermitted`는 capability에서 제외한다. IPC 변경 시 [스펙 §2.5](SPEC.md#25-ipc-계약)의 계약과 §2.6.1의 명령 수를 갱신한다.
- 문서에서 읽은 원문과 구조화 값은 `textContent`로 넣는다. 렌더링 결과는 [스펙 §2.6.4](SPEC.md#264-콘텐츠-정화)의 정화 규칙을 따르며, 문서 렌더링 HTML은 ammonia를 거친 뒤 `innerHTML`에 넣는다.
- UI 문구와 주석은 한국어로 작성한다.

## 검증과 변경 범위

- 완료 보고 전에 [개발 검증 절차](docs/VALIDATION.md)에 따라 **변경 범위에 해당하는 테스트만** 실행하고 결과를 기록한다(Rust 변경 시 `cargo test`, 앱 UI·동작 변경 시 디버그 빌드와 영향받는 단계의 수용 시험). 공통 코어 변경이나 릴리스 전처럼 전체 회귀 시험이 필요하다고 판단되면 임의로 전부 돌리지 않고 사용자에게 알린다. 앱 UI는 디버그 자체 보고서로 검증하며, 실행할 수 없는 항목과 실패는 명시한다.
- 원격 저장소 푸시, 서명·공증, 배포는 사용자 확인 후 진행한다.
- 평소 작업은 `develop`(또는 develop에서 만든 작업 브랜치)에 커밋한다. `main`에는 직접 커밋·푸시하지 않고, 릴리스할 때만 develop→main PR을 병합 커밋으로 합친다.
