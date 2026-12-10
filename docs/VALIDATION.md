# 개발 검증 절차

수용 기준은 [스펙 §10](../SPEC.md#10-구현-단계와-완료-기준)과 [§14.9](../SPEC.md#149-완료-기준), 최신 결과는 [인계 문서](HANDOFF.md#구현-및-검증-상태)에 있다. 설치기와 서명·공증 검증은 [배포 안내](RELEASE.md)를 따른다.

## 기본 검증

평소 작업에서는 **변경 범위에 해당하는 시험만** 실행한다.

- 문서·스펙·미리보기만 수정: 필요 시 미리보기 샘플 재생성(`render_md`) 또는 브라우저 확인만 수행한다.
- Rust 코드 수정: 저장소 루트에서 `cargo test`를 실행하고, 동작 변화가 있으면 영향받는 단계의 수용 시험만 추가 실행한다.
- 앱 UI·동작 수정: 해당 OS의 디버그 앱을 빌드한 뒤 **변경된 기능에 해당하는 단계의 수용 시험만** 실행한다(수용 시험에는 GUI 세션이 필요하다).
- 공통 코어(렌더러·상태·감시·탭 기반) 대폭 변경이나 릴리스·머지 전처럼 **전체 회귀 시험이 필요하다고 판단되면, 바로 전부 실행하지 않고 사용자에게 먼저 알린다.**

```sh
cargo test --manifest-path src-tauri/Cargo.toml
```

macOS (감시·뷰어 코어 등 P02 범위 확인 예시)

```sh
(cd src-tauri && cargo tauri build --debug --bundles app) && \
  python3 -I scripts/p02_acceptance.py
```

Windows PowerShell

```powershell
Push-Location src-tauri
try {
    cargo tauri build --debug --no-bundle
} finally {
    Pop-Location
}
```

빌드가 성공하면 저장소 루트에서 변경 범위에 해당하는 스크립트를 실행한다(예: P02).

```powershell
python -I scripts/p02_acceptance.py
```

## 수용 시험

수용 시험 스크립트는 기본 Cargo 출력 경로를 사용한다. Windows에서는 `src-tauri/target/debug/glide.exe`, macOS에서는 `src-tauri/target/debug/bundle/macos/Glide.app` 안의 `Contents/MacOS/glide`를 실행한다. 아래 스크립트는 저장소 루트에서 `python3 -I <스크립트>` 또는 Windows의 `python -I <스크립트>`로 실행한다.

| 단계 | 실행 대상 |
|---|---|
| P01 앱 셸 | [p01_acceptance.py](../scripts/p01_acceptance.py). 네트워크 원격 이미지 허용까지 확인하려면 `--with-network` 추가 |
| P02 뷰어 코어 | [p02_acceptance.py](../scripts/p02_acceptance.py), 기본 20초 연속 쓰기. 수용 기준의 2분 연속 쓰기는 `--burst-seconds 120`으로 실행 |
| P03 편집 | [p03_acceptance.py](../scripts/p03_acceptance.py) |
| P04 렌더링 확장 | [p04_acceptance.py](../scripts/p04_acceptance.py) |
| P05 읽기 화면 보강 | [p05_acceptance.py](../scripts/p05_acceptance.py). 화면 폭 4단계(640·780·1080·1360px)와 인쇄 CSS 규칙을 자동 판정하며, 재시작 복원과 인쇄 용지 폭 제한은 앱에서 추가 확인 |
| P06 ERD | [p06_acceptance.py](../scripts/p06_acceptance.py) |
| P07 편의·배포 | [p07_acceptance.py](../scripts/p07_acceptance.py), 설치 검증은 [배포 안내](RELEASE.md) 참고 |
| P08 문서 연결·내보내기 | [p08_acceptance.py](../scripts/p08_acceptance.py) |
| P09 에이전트 문서 도구 | [변경 기록·체크박스·외부 편집기 수동 시험](#p09-변경-기록체크박스외부-편집기) |
| P10 플로차트 도구 | [플로차트 수동 시험](#p10-플로차트-탐색과-성능) |
| P11 문서 탭 | [p11_acceptance.py](../scripts/p11_acceptance.py), [탭 수동 시험](#p11-탭-전환복원일괄-갱신) |

P04는 편집 입력 중 창이 비활성화되면 해당 표본을 다시 측정한다. macOS 스크립트는 시험 앱의 비활성 보고를 받으면 해당 창을 전면으로 가져온다. 자동 전환이 되지 않거나 미니맵 보고서가 지연되면 시험 창을 전면에 둔 상태로 재실행한다. Windows에서 일반 앱이 이미 떠 있으면 단일 인스턴스 동작으로 시험 인수가 기존 창에 전달될 수 있다.

P04 ⑪-b는 캐시 30/30 적중, JS 수신부터 UI 반영까지 `domMs < 500`, 파일 쓰기 종료부터 UI 반영까지 `wallMs < 1000`을 모두 판정한다. `구간 분해(ms)`의 실측 디바운스를 뺀 종단 간 시간은 500ms 미만 목표와 비교해 별도로 기록한다.

### 디버그 앱 자체 보고서

디버그 앱을 `MDV_SELFTEST=<보고서 JSON 경로>`로 실행하면 [UI의 SelfTest](../ui/app-selftest.js)가 결과를 기록한다. `debug_report`는 릴리스 빌드에서 파일을 쓰지 않는다. 시험용 세션과 복구 사본이 필요하면 `MDV_SELFTEST_DATA`에 별도 임시 디렉터리를 지정하고, 시험용 문서를 사용한다.

macOS에서 디버그 앱 자체 보고서를 직접 남기는 예시다.

```sh
open -n --env MDV_SELFTEST="$TMPDIR/glide-shell.json" \
  -a src-tauri/target/debug/bundle/macos/Glide.app \
  devtools/preview/workspace/docs/preview-cases.md
```

Windows PowerShell에서는 새 시험 셸에서 실행한 뒤 임시 보고서를 확인한다.

```powershell
$env:MDV_SELFTEST = Join-Path $env:TEMP ('glide-shell-' + $PID + '.json')
& .\src-tauri\target\debug\glide.exe (Resolve-Path devtools/preview/workspace/docs/preview-cases.md).Path
```

## 수동 수용 시험

각 OS의 디버그 앱에서 별도 임시 작업 폴더를 열고 시험 문서의 복사본을 사용한다. 앱을 다시 여는 시험에서는 같은 시험용 세션 디렉터리를 사용한다. OS·빌드 커밋·성공 여부·실측값을 [인계 문서](HANDOFF.md#구현-및-검증-상태)에 기록한다. 전체 판정 항목은 [스펙 §14.9](../SPEC.md#149-완료-기준)에 있다.

### 앱 내 업데이트

- `/app-preview?platform=windows&update=download`에서 설치 파일 자동 다운로드와 **다운로드 완료 → 다운로드 폴더 열기**를 확인한다. `&updateError=1`은 첫 다운로드 실패와 **다시 시도**를 시연한다. 실제 앱에서는 상위 버전의 공개 테스트 파일로 다운로드 경로, SHA-256, OS 다운로드 표시를 확인한다.
- `/app-preview?platform=windows&update=demo`에서는 새 버전 안내, 나중에, 수동 확인, 다운로드 진행률, 미저장 문서 취소, 재실행 후 완료 표시를 시연한다. `&updateError=1`을 붙이면 첫 다운로드 실패 뒤 다시 시도할 수 있다.
- 서명된 설치본은 격리된 테스트 계정의 앱 데이터에 있는 `app-update.json`으로 확인한다. `lastChecked`를 마지막 성공 후 7일 전후의 유닉스 초로 조절해 조회 시점을 판정한다. 7일 경과 상태에서 오프라인으로 시작한 뒤 재연결하고, 설정에서 7일 전에도 수동 조회가 되는지 확인한다.
- Windows·macOS 각각에서 미저장 문서를 열어 다운로드 뒤 설치를 취소해 본다. 설치를 계속하면 탭을 복원한 새 버전에서 완료 알림이 한 번 표시되는지 확인한다. 배포 파일과 서명은 [배포 안내](RELEASE.md#앱-내-업데이트)를 따른다.

### P09 변경 기록·체크박스·외부 편집기

1. **변경 묶음.** 시험 문서를 읽기 화면에 열어 둔다. 외부에서 1초 간격으로 번호가 붙은 줄을 2분간 추가하고 7초 이상 기다리는 동작을 세 번 반복한다. 앱 메뉴 **보기 → 변경 기록**에서 `외부` 항목이 세 개이고 각각 해당 묶음의 마지막 줄을 포함하는지 확인한다. 새로 연 문서에서 5초 간격의 외부 저장도 한 항목에 쌓이는지 확인한다.
2. **비교와 복원.** 변경 기록 두 항목을 선택해 Diff의 추가·삭제 줄과 각 시점의 원문을 비교한다. 한 항목만 선택해 **이 시점으로 되돌리기**를 누른다. 저장하기 전 디스크 파일은 그대로이고 편집기에만 선택본이 보이는지, `Cmd/Ctrl+Z` 한 번으로 직전 편집본이 돌아오는지 확인한다.
3. **읽기 체크박스.** [종합 검증 샘플](../devtools/preview/workspace/docs/preview-cases.md)의 복사본을 읽기 모드로 연다. 마우스로 선택한 뒤 `Tab`과 `Space`로 다른 항목을 토글한다. 토글할 때마다 저장 전후 바이트를 비교해 대괄호 안 공백 또는 `x` 한 바이트만 달라졌는지 확인한다. UTF-8·BOM·CRLF·CP949 복사본에서도 반복한다. 토글 직후 편집 모드에 들어가 상태가 유지되는지, 연속 토글에서 **작성 중**이 켜지지 않는지 확인한다. 읽기 전용·혼합 개행·외부 작성 중 문서의 토글은 비활성 상태여야 한다.
4. **외부 편집기.** 한글과 공백이 포함된 경로의 문서를 열고 읽기 화면을 특정 문단에 맞춘다. `Cmd/Ctrl+Shift+E`로 현재 설정된 편집기가 그 문단의 시작 줄을 여는지 확인한다. 편집 모드에서는 커서 줄이 열리는지, 미저장 변경이 있을 때 **저장 후 열기 / 그냥 열기 / 취소**가 각각 동작하는지 확인한다. macOS에서는 파일명에 콜론을 넣은 복사본도 확인하고, 편집기별 결과는 해당 편집기가 지정된 세션에서 기록한다.

### P10 플로차트 탐색과 성능

1. [종합 검증 샘플](../devtools/preview/workspace/docs/preview-cases.md)의 **플로차트 도구** 절을 열고 각 블록의 **플로차트 도구 → 구조 점검**을 펼친다. 노드·간선 수와 시작·끝·고립·순환 판정을 문서의 기대값과 비교한다.
2. 첫 블록에서 ID `B`를 검색해 선택한다. 상류 `A`와 하류 `C·D·E·F`가 구분되는지 확인한다. **두 노드 경로**에서 `A → F`, `F → A`, `A → I`를 차례로 선택해 경로·반대 방향 안내·양방향 경로 없음이 각각 표시되는지 확인한다. 서브그래프의 `OUT → DONE`도 선택하고, 동일한 순환 블록 두 개의 강조와 확대 상태가 서로 간섭하지 않는지 확인한다.
3. 첫 블록에서 **방향 바꾸기 → 원래 방향**을 실행하고 디스크 바이트가 같은지 비교한다. ID `D`를 선택해 **원문으로 이동**을 누르면 frontmatter를 포함한 원문에서 `D`가 처음 등장한 줄에 커서가 놓여야 한다. 그림의 `A`를 클릭해도 새 브라우저 창이 열리지 않는지 확인한다.
4. `N1 → N2 → … → N200`인 Mermaid 직선 그래프를 별도 문서로 열고 도구에서 시작·도착 노드를 고른다. 도착 노드 선택부터 강조 표시까지 실측해 100ms 미만인지 기록한다. 아래의 [대형 시험 자료](#대형-시험-자료)를 사용할 수 있다.

### P11 탭 전환·복원·일괄 갱신

1. **편집 상태.** 트리에서 `A.md`와 `B.md`를 각각 탭으로 연다. A를 저장하지 않고 편집한 뒤 B를 방문했다가 돌아온다. 확인창 없이 A의 초안·커서·실행 취소 기록이 유지되는지 확인한다. 배경의 A를 외부 편집기로 수정하면 A에만 충돌이 표시되고, A로 돌아올 때 편집본과 디스크본을 둘 다 확인할 수 있어야 한다.
2. **세션과 닫기.** 미저장 변경을 해결하고 탭을 드래그해 순서를 바꾼다. 각 탭에서 서로 다른 제목을 화면 맨 위에 맞추고, 두 번째 탭을 활성화한 채 앱을 정상 종료한다. 같은 작업 폴더로 다시 열어 목록·순서·활성 탭·스크롤 위치를 확인한다. macOS `Cmd+W`, Windows `Ctrl+W`로 활성 탭만 닫고, 마지막 탭을 닫으면 빈 화면이 표시되는지 확인한다.
3. **20탭과 대형 초안.** 약 1MiB인 문서 20개를 연다. 최근 사용한 두 탭 사이를 이동해 선택부터 본문 표시까지 150ms 미만인지 확인하고, 최근 활성 5개 밖 탭의 재렌더링 시간도 기록한다. 별도 시험에서 5MB를 넘는 문서를 편집해 배경 탭으로 보냈다가 돌아오고, 편집본·실행 취소와 전환 시간을 확인한다.
4. **일괄 외부 갱신.** 임시 Git 저장소에서 20개 문서의 본문에 서로 다른 표식이 있는 두 커밋을 준비한다. 20개 탭을 모두 저장된 상태로 열고 외부 터미널에서 두 커밋 사이를 전환한다. 전환 완료 후 1초 안에 활성 탭의 새 표식이 보이는지 기록한다. 배경 탭도 활성화했을 때 최신 표식과 읽던 위치가 맞는지 확인한다.

### 대형 시험 자료

필요하면 빈 임시 폴더에서 다음 Python 코드를 실행해 플로차트와 탭 시험 자료를 만든다. 같은 이름의 파일이 있으면 중단한다.

```python
from pathlib import Path


def write_new(name, text):
    with Path(name).open('x', encoding='utf-8', newline='\n') as file:
        file.write(text)


edges = '\n'.join(f'  N{i} --> N{i + 1}' for i in range(1, 200))
write_new('flowchart-200.md', '# 노드 200개\n\n```mermaid\nflowchart LR\n' + edges + '\n```\n')
paragraphs = ''.join(f'Paragraph {i:04} ' + 'a' * 236 + '\n\n' for i in range(4096))
for tab in range(1, 21):
    write_new(f'tab-{tab:02}.md', f'# 탭 {tab:02}\n\n표식 A\n\n' + paragraphs)
write_new('large-draft.md', '# 대형 초안\n\n' + paragraphs * 6)
```

## 골든 파일 갱신

렌더링 출력을 의도적으로 바꿨으면 macOS에서 아래 명령을 실행하고 [골든 HTML](../src-tauri/tests/render/)의 diff를 직접 검토한다.

```sh
UPDATE_GOLDEN=1 cargo test --manifest-path src-tauri/Cargo.toml golden
```

## 브라우저 미리보기

저장소 루트에서 서버를 실행하고 `http://localhost:8766/preview`를 연다. Windows에서는 `python3` 대신 `python`을 사용한다. 기본 포트가 이미 사용 중이면 스크립트 뒤에 포트 번호를 지정한다.

```sh
python3 -I devtools/preview/serve.py
```

디자인 변경은 [프로토타입 원본](../prototypes/glide-ui.html)에 반영하고 `/preview`에서 확인한다. 기존 프로토타입 경로도 `/preview`로 연결된다.

디자인 프리뷰에서 샘플 문서의 상태를 보려면 `?demo=writing`, `?demo=changed`, `?demo=save-error`, `?demo=conflict` 중 하나를 붙인다.

앱 적용 이후에는 `/app-preview`로 실제 `ui/` 파일과 [모의 Tauri API](../devtools/preview/mock-tauri.js)를 검증한다. 빈 화면은 `/app-preview?empty=1`, Windows 동작은 `/app-preview?platform=windows`, 느린 렌더링은 `/app-preview?renderDelay=400`(밀리초)에서 확인한다. 네이티브 IPC·파일 연결·저장·감시는 디버그 앱에서 확인한다.

변경 표시를 비교하려면 [디자인 미리보기](http://localhost:8766/preview?demo=changed&platform=windows)와 [앱 미리보기](http://localhost:8766/app-preview?demo=changed&platform=windows)를 연다. 두 화면에서 **Git 변경**을 켜면 아키텍처 문서의 **목표와 비목표** 절에는 파란색 수정선, **구성 요소** 절에는 청록색 추가선이 나란히 표시된다. 왼쪽 선은 Git, 본문 가까운 선은 외부 변경이다. **외부 변경 2곳**을 눌러 표시선을 켜고 끄고, `F7`이나 이동 버튼으로 이동하면 **외부 변경 1/2**처럼 현재 위치가 표시된다. 표시선을 켜고 꺼도 제목의 들여쓰기와 줄바꿈은 유지된다.

`/app-preview?sample=cases`를 열거나 파일 트리에서 `docs/preview-cases.md`를 선택하면 [종합 샘플](../devtools/preview/workspace/docs/preview-cases.md)을 볼 수 있다. 문서의 목차에서 서식·이미지·링크·표·수식·다이어그램·편집 케이스로 이동한다. 문서 끝의 P01~P11 표에는 디버그 앱에서 확인하는 항목을 모아 둔다.

코드 언어 변경은 [디자인 프리뷰](http://localhost:8766/preview)의 **3. 결제 승인 흐름** 또는 [앱 프리뷰](http://localhost:8766/app-preview?sample=cases)의 **코드와 수식**에서 시연한다. `PaymentStatus.java` 블록의 `text` 라벨을 눌러 **Java → 저장**을 선택하고, 구문 강조와 원문의 언어 태그를 확인한다. 디자인 프리뷰는 브라우저에, 앱 프리뷰는 현재 모의 세션에 샘플 원문을 저장한다. 실제 `.md` 저장은 디버그 앱에서 샘플 복사본으로 확인한다.

샘플 문서나 렌더링 결과를 갱신할 때는 `src-tauri/`에서 아래 명령을 실행한다. 앱과 같은 렌더러가 출력한 JSON을 확인한 뒤 [미리보기 샘플](../devtools/preview/sample-docs.json)에 반영한다.

```sh
cargo run -q --example render_md -- \
  ../devtools/preview/workspace/docs/architecture.md \
  ../devtools/preview/workspace/docs/adr/007-idempotency.md \
  ../devtools/preview/workspace/README.md \
  ../devtools/preview/workspace/docs/onboarding.md \
  ../devtools/preview/workspace/docs/adr/008-outbox.md \
  ../devtools/preview/workspace/docs/preview-cases.md
```
