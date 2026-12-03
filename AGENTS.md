# AGENTS.md — md-viewer 작업 규칙 (Codex·기타 에이전트용)

이 저장소는 Rust(Tauri 2) 기반 Markdown 뷰어·에디터 `md-viewer`다. 작업을 시작하기 전에 아래 두 문서를 먼저 읽는다.

1. `docs/HANDOFF.md` — 구현·검증 상태, 수용 시험과 코드 위치
2. `SPEC.md` — 현행 설계 및 인터페이스 기준. 구현은 스펙의 절 번호(§)를 근거로 한다

## 원칙
- **스펙이 기준이다.** 스펙과 다르게 구현해야 하면 코드보다 먼저 `SPEC.md`를 고치고, [별도 이력 파일](docs/history/CHANGELOG.md)에 이유를 남긴다.
- **npm/Node를 쓰지 않는다.** UI는 `ui/`의 정적 HTML/CSS/JS다. 외부 라이브러리는 `ui/vendor/`에 내려받아 넣고 `ui/vendor/VENDOR.md`에 출처·버전·SHA-256을 기록한다.
- **보안 경계를 지킨다** (SPEC §2.4, §2.6):
  - 파일 접근은 `src-tauri/src/paths.rs` 정책을 거치는 자체 명령으로만 한다. `tauri-plugin-fs`를 추가하지 않는다.
  - 새 명령은 `build.rs`의 `AppManifest` 목록, `main.rs`의 `generate_handler!`, `capabilities/main.json`, `devtools/preview/mock-tauri.js` 네 곳에 모두 등록한다.
  - JS는 파일 경로를 직접 넘겨 루트 밖을 열 수 없다. OS·대화상자 입력은 `open_queue`의 일회성 요청 ID로만 연다.
  - 문서에서 나온 값은 `textContent`로만 DOM에 넣는다. `innerHTML`은 ammonia를 거친 렌더링 결과에만 쓴다.
- **UI 문구와 주석은 한국어**로 쓴다.
- 완료를 주장하기 전에 아래 검증을 실제로 돌리고, 결과를 숨기지 않는다.

## 빌드·검증

저장소 루트에서 실행한다.

```bash
cargo test --manifest-path src-tauri/Cargo.toml
(cd src-tauri && cargo tauri build --debug --bundles app)  # macOS
python3 -I scripts/p1b_acceptance.py
```

Windows는 `src-tauri`에서 `cargo tauri build --debug --no-bundle`로 빌드한 뒤 저장소 루트에서 `python -I scripts/p1b_acceptance.py`를 실행한다. [단계별 수용 시험](docs/HANDOFF.md#수용-시험)

- 렌더링 출력을 의도적으로 바꿨다면 macOS에서 `UPDATE_GOLDEN=1 cargo test --manifest-path src-tauri/Cargo.toml golden`을 실행하고 `src-tauri/tests/render/*.html`을 직접 검토한다.
- 앱 UI 검증은 **디버그 빌드 전용 자체 보고서**로 한다: 환경 변수 `MDV_SELFTEST=<json 경로>`로 실행하면 UI가 렌더링 결과를 JSON으로 기록한다(`ui/app.js`의 `SelfTest`). 화면 캡처 권한이 없어도 된다.
  ```bash
  open -n --env MDV_SELFTEST="$TMPDIR/r.json" -a src-tauri/target/debug/bundle/macos/md-viewer.app fixtures/p1a/workspace/security.md
  ```
- **디자인 미리보기**: `python3 -I devtools/preview/serve.py` 실행 후 `http://localhost:8766/preview`. 실제 `ui/` 파일을 모의 Tauri API(`devtools/preview/mock-tauri.js`)와 함께 브라우저에서 띄운다. 예시 문서는 앱과 같은 렌더러로 만든다: `cd src-tauri && cargo run -q --example render_md -- ../devtools/preview/workspace/docs/architecture.md ../devtools/preview/workspace/docs/adr/007-idempotency.md > ../devtools/preview/sample-docs.json`. UI 명령·이벤트를 추가하면 모의 객체에도 추가한다.
- 릴리스 빌드에서는 `debug_report`가 아무것도 쓰지 않는다. `debug_unpermitted` 명령은 **일부러** capability에서 빼 둔 권한 거부 시험용이다. 허용 목록에 추가하지 않는다.

## 하지 말 것
- `fixtures/p1a/outside-secret.png`, `fixtures/p1a/outside.md`는 "루트 밖" 시험용이다. 워크스페이스 안으로 옮기지 않는다.
- `reviews/`의 외부 검토 기록과 `docs/history/`의 이전 스펙은 수정하지 않는다.
- 사용자 확인 없이 원격 저장소 push, 서명·공증, 배포를 하지 않는다.
