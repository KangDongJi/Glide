# md-viewer

<img src="packaging/icon/icon-256.png" width="96" alt="md-viewer 아이콘" align="right">

Rust(Tauri 2)로 만든 초경량 Markdown 뷰어·에디터입니다. 개발 기술서, 아키텍처 설계서, AI 에이전트가 **지금 작성 중인** `.md`를 빠르게 열고, 흔들림 없이 보고, 데이터 손실 없이 가볍게 고치는 것을 목표로 합니다.

- **Node/npm 없이** Rust 도구만으로 빌드합니다. UI는 정적 HTML/CSS/JS이며 실행 파일에 내장됩니다.
- 대상 플랫폼은 macOS·Windows입니다. Linux는 공식 지원하지 않습니다.

> 개발 중인 프로젝트입니다. 현재 P2(편집)까지 macOS에서 완료됐습니다. 진행 상황은 [로드맵](#로드맵)을 보세요.

## 주요 기능

**보기**
- comrak(GFM) 렌더링 → ammonia 정화. 문서 안의 `<script>`·`on*`·`javascript:` 링크는 실행되지 않습니다.
- YAML frontmatter를 표로 표시합니다.
- 워크스페이스 폴더의 문서 트리와 필터를 제공합니다.
- **실시간 감시**: 외부에서 파일이 바뀌면 바로 다시 그립니다. AI가 연속으로 써도 보던 문단(스크롤 앵커)을 유지합니다.
- 인코딩 자동 판별: UTF-8, UTF-8 BOM, CP949, CRLF.
- 라이트/다크 테마, 네이티브 인쇄·PDF.

**편집**
- CodeMirror 6 분할 편집과 미리보기(`Cmd/Ctrl+E`로 전환).
- 데이터를 잃지 않는 저장 절차:
  - 무편집 저장 시 원본 바이트를 그대로 보존합니다.
  - 외부 변경과 충돌하면 감지하고, Diff를 보여 줍니다.
  - 저장에 실패하면 복구 사본을 만듭니다.
- 클립보드 이미지를 붙여넣으면 문서 옆 `assets/`에 PNG로 저장하고 링크를 넣습니다.

**보안**
- 파일 접근은 워크스페이스 루트 안으로 제한됩니다.
- 로컬 이미지는 전용 `mdlocal://` 프로토콜로만 읽습니다.
- CSP를 적용하고, 명령마다 capability로 권한을 줍니다.

## 빌드

준비물: [Rust](https://rustup.rs/)와 `tauri-cli`

```bash
cargo install tauri-cli --version "^2" --locked
```

```bash
cd src-tauri
cargo tauri dev                              # 개발 실행
cargo tauri build                            # 릴리스 .app/DMG(macOS), NSIS 설치기(Windows)
cargo tauri build --debug --bundles app      # 디버그 .app
```

## 테스트

```bash
cd src-tauri && cargo test                   # 단위·골든 테스트
python3 -I scripts/p1b_acceptance.py         # P1b 수용 시험 (뷰어)
python3 -I scripts/p2_acceptance.py          # P2 수용 시험 (편집)
```

- 수용 시험은 디버그 앱을 실제로 띄우므로, 샌드박스가 아닌 **GUI 세션의 터미널**에서 실행해야 합니다.
- 렌더링 출력을 의도적으로 바꿨다면 `UPDATE_GOLDEN=1 cargo test golden`으로 골든 파일을 갱신하고, 바뀐 `src-tauri/tests/render/*.html`을 직접 검토하세요.

브라우저에서 UI 디자인만 볼 때는 모의 Tauri API를 쓰는 미리보기 서버를 띄웁니다.

```bash
python3 -I devtools/preview/serve.py         # http://localhost:8766/preview
```

## 로드맵

| 단계 | 범위 | 상태 |
|---|---|---|
| P1a | Tauri 셸, 보안 경계, 열기 요청, 인쇄·테마 | macOS 완료 |
| P1b | 뷰어 코어: 렌더링, 트리, 감시, 스크롤 앵커, 인코딩 | macOS 완료 |
| P2 | 편집기, 저장 절차, 충돌 처리, 이미지 붙여넣기 | macOS 완료 |
| P3a | Mermaid, KaTeX, 코드 블록 도구, 섹션 접기, 변경 하이라이트 | 예정 |
| P3b | ERD 뷰어, DDL → ERD | 예정 |
| P4 | 빠른 열기, 전체 검색, 서명·공증, 설치기 | 예정 |
| P5 | 깨진 링크 검사, 백링크, Git 변경 표시, HTML 내보내기 | 예정 |

Windows 검증은 아직 하지 않았습니다.

## 저장소 구조

```
src-tauri/   Rust 백엔드 (명령, 경로 정책, 렌더링, 저장, 감시)
ui/          정적 UI (HTML/CSS/JS), ui/vendor/ 에 내장 라이브러리
scripts/     수용 시험 스크립트
fixtures/    시험용 문서
devtools/    브라우저 미리보기 도구
packaging/   앱 아이콘
docs/        인계 문서(HANDOFF.md)와 이전 스펙
SPEC.md      기획·설계 기준
```

설계 근거는 [`SPEC.md`](SPEC.md), 현재 진행 상태는 [`docs/HANDOFF.md`](docs/HANDOFF.md)에 있습니다.

## 라이선스

[MIT](LICENSE)

내장 라이브러리의 라이선스는 [`ui/vendor/VENDOR.md`](ui/vendor/VENDOR.md)를 보세요. CodeMirror 6은 MIT입니다.
