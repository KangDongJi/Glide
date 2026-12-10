---
title: Glide 미리보기 검증 샘플
status: review
tags: [미리보기, 기술 문서, QA]
owner: 문서 팀
reviewed: true
revision: 3
reviewDate: 2026-12-07
notes: null
display:
  width: wide
  language: ko
---

# Glide 미리보기 검증 샘플

목차에서 확인할 케이스로 이동합니다. 각 예제에는 조작 방법이나 기대 결과가 있습니다. 파일 감시, 인코딩, 실제 저장처럼 OS가 관여하는 케이스는 맨 아래 절차를 따릅니다.

## 문서 구조와 읽기 화면

- 상단 **문서 정보**에서 상태·배열·날짜·숫자·논리값·빈 값·중첩 값을 확인합니다. `owner`나 `tags`를 눌러 수정하고, `Esc`로 취소해 봅니다.
- 아래의 같은 이름을 가진 제목 두 개를 목차에서 각각 선택합니다. 한글 앵커, 접힌 섹션 펼치기, 도착 강조, 미니맵의 위치도 확인합니다.
- 설정에서 좁게·보통·넓게·아주 넓게, 라이트·다크, 글꼴과 줄 간격을 바꿔 봅니다.

### 같은 제목

첫 번째 제목입니다. 섹션 도구에서 **앵커 링크 복사**와 **원문 복사**를 확인합니다.

#### 한 단계 더 깊은 제목

긴 한국어 문장이 좁은 창에서도 여백 안에서 줄바꿈되는지 확인합니다. 오른쪽 눈금이 들어갈 공간이 부족하면 본문 상단의 목차를 펼쳐 같은 절로 이동합니다.

### 같은 제목

두 번째 제목입니다. 목차에서 이 절을 골랐을 때 첫 번째 제목과 다른 문단으로 이동해야 합니다.

## 인라인 서식과 인용

**굵게**, *기울임*, ~~취소선~~, `inline_code()`, `Ctrl` + `F`를 한 줄에 표시합니다. 자동 링크는 <https://example.com/>이고 각주는 이 문장에 연결됩니다.[^preview]

1. 번호가 있는 목록
   - 깊이가 다른 글머리표
   - 두 번째 하위 항목
2. 다음 번호 항목

> 일반 인용문입니다.
>
> > 인용 안에 다른 인용이 들어 있습니다.

> [!NOTE]
> 관련 배경을 설명합니다.

> [!TIP]
> 더 빠른 조작을 알려 줍니다.

> [!IMPORTANT]
> 읽기 전에 알아야 할 조건입니다.

> [!WARNING]
> 조작 전에 확인할 사항입니다.

> [!CAUTION]
> 되돌리기 어려운 변경을 표시합니다.

---

[^preview]: 본문 번호와 각주 끝의 돌아가기 링크를 각각 눌러 봅니다.

## 표와 체크박스

표 상단의 TSV·Markdown 복사를 확인합니다. 라이브 프리뷰가 켜진 읽기 화면에서는 더블클릭으로 텍스트를 선택하고 **편집**으로 전환합니다. 라이브 프리뷰를 끄면 읽기 화면에서 셀을 직접 수정할 수 있습니다. 각 표의 오른쪽 손잡이를 끌어 너비를 바꿀 수 있습니다. 좁은 표는 안에서 가로로 스크롤하며, 손잡이를 더블클릭하거나 Home을 누르면 자동 너비로 돌아옵니다.

| 이름 | 설명 | 수량 |
| :--- | :---: | ---: |
| 기본 값 | 한글과 **굵은 글씨** | 12 |
| 이스케이프 | 왼쪽 \| 오른쪽 | 3 |
| 빈 셀 | | 0 |
| 줄바꿈 | https://example.com/preview/markdown/tables/long-address-for-wrapping | 1000 |

라이브 프리뷰에서는 셀 입력 중 `Tab`·`Shift+Tab`으로 옆 셀, `Enter`로 아래 셀로 이동합니다. 읽기 모드의 체크박스는 클릭과 `Space`로 토글합니다.

- [x] 완료 항목
- [ ] 미완료 항목
  - [ ] 중첩 항목

## 코드와 수식

파일명 라벨, 구문 강조, 줄 번호와 복사를 확인합니다.

아래 블록의 `text` 라벨을 누르고 **Java → 저장**을 선택합니다. `PaymentStatus.java`와 코드 내용은 유지되고 구문 강조가 적용됩니다. 원문에서 여는 펜스의 `text`가 `java`로 바뀐 것을 볼 수 있습니다.

```text title="PaymentStatus.java"
public final class PaymentStatus {
    public String label() {
        return "APPROVED";
    }
}
```

```rust title="preview.rs"
fn main() {
    let title = "Glide";
    println!("{title} 미리보기");
}
```

```diff title="review.diff"
  제목 유지
-이전 문단
+수정한 문단
```

```json title="config.json"
{
  "app": "Glide",
  "theme": "system",
  "docWidth": "wide",
  "features": ["erd", "flowchart", "katex"]
}
```

```bash title="build.sh"
cargo test --manifest-path src-tauri/Cargo.toml
```

<details>
<summary>접어 둔 부가 설명 펼치기 (&lt;details&gt; 허용 태그 확인)</summary>

본문 안에 보조 설명이나 긴 로그 요약을 접어 둘 수 있습니다. 펼친 상태에서 복사·검색 동작도 확인합니다.

</details>

31줄 블록입니다. 긴 코드 자동 접기를 켜면 이 블록의 펼치기 버튼을 확인할 수 있습니다.

```text title="long-output.txt"
01 시작
02 준비
03 입력
04 읽기
05 정규화
06 제목
07 문단
08 인용
09 강조
10 링크
11 코드
12 표
13 목록
14 체크박스
15 이미지
16 수식
17 다이어그램
18 속성
19 검색
20 목차
21 미니맵
22 앵커
23 편집
24 저장
25 변경 기록
26 탭
27 인쇄
28 내보내기
29 검토
30 정리
31 완료
```

인라인 수식 $E = mc^2$와 아래 블록 수식을 확인합니다. 블록 수식을 더블클릭해서 원문을 표시합니다.

$$
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
$$

아래는 정의되지 않은 명령을 넣은 수식입니다. 오류가 인접한 정상 수식에 영향을 주지 않아야 합니다.

$$\glideUnknownCommand{x}$$

## 이미지와 링크

**정상 로컬 이미지**

![Glide 로고](../images/logo.png)

**없는 로컬 이미지**. 대체 문구가 남아야 합니다.

![누락된 이미지](../images/preview-missing.png)

**원격 이미지**. 기본 상태에서 차단 표시를 확인합니다.

![원격 이미지 예제](https://example.invalid/glide-preview.png)

| 링크 케이스 | 예제 |
| --- | --- |
| 같은 문서의 제목 | [코드와 수식](#h-코드와-수식) |
| 다른 문서 상대 경로 | [ADR-007](adr/007-idempotency.md) |
| 루트 기준 제목 링크 | [온보딩 문서 제목](/docs/onboarding.md#h-온보딩-가이드) |
| 외부 링크 | [예제 사이트](https://example.com/) |
| 없는 문서 | [누락된 문서](preview-missing.md) |
| 없는 제목 | [누락된 제목](onboarding.md#h-없는-제목) |

정화에 쓰는 확인용 태그입니다. 이 줄은 남아 있고 다음 HTML 태그는 화면 요소를 만들지 않습니다.

<span data-preview-marker="removed">정화 확인용 HTML</span>

## Mermaid 다이어그램과 오류

승인 시퀀스·상태 전이·클래스·일정 다이어그램에서 보기·원문 전환, 전체화면, 확대·이동을 확인합니다. 일반 휠로 페이지를 스크롤하고 `Cmd/Ctrl`과 함께 쓰면 다이어그램을 확대합니다. SVG·PNG 내보내기는 디버그 앱에서 확인합니다.

### 시퀀스 다이어그램

```mermaid
sequenceDiagram
  actor U as 사용자
  participant A as 앱
  participant S as 승인 서비스
  U->>A: 승인 요청
  A->>S: 요청 전달
  S-->>A: 처리 결과
  A-->>U: 결과 표시
```

### 상태 다이어그램

```mermaid
stateDiagram-v2
  [*] --> PENDING: 결제 요청
  PENDING --> APPROVED: PG 승인
  PENDING --> FAILED: 승인 거절
  APPROVED --> SETTLED: 정산 완료
  APPROVED --> VOIDED: 승인 취소
  SETTLED --> [*]
  FAILED --> [*]
  VOIDED --> [*]
```

### 클래스 다이어그램

```mermaid
classDiagram
  class DocumentSession {
    +u64 docId
    +String diskHash
    +bool editing
    +save()
  }
  class Timeline {
    +Vec~Entry~ entries
    +diff(from, to)
  }
  class Watcher {
    +watch(root)
  }
  DocumentSession "1" *-- "1" Timeline : keeps
  Watcher ..> DocumentSession : notifies
```

### 간트 차트

```mermaid
gantt
  title 릴리스 일정 예시
  dateFormat YYYY-MM-DD
  section 코어
    렌더러·정화     :done, a1, 2026-12-01, 2d
    편집·충돌 복구  :done, a2, after a1, 2d
  section 시각화
    ERD·플로차트    :active, b1, after a2, 3d
    패키징·배포     :b2, after b1, 2d
```

### 문법 오류 격리

아래 블록에는 도형 문법 오류가 있습니다. 오류 안내와 원문을 표시하고, 앞뒤의 정상 다이어그램은 렌더링합니다.

```mermaid
flowchart LR
  A["닫히지 않은 레이블
```

## 플로차트 도구

각 블록에서 **플로차트 도구 → 구조 점검**을 열고 아래 기대값을 비교합니다. 원문으로 이동하면 frontmatter를 포함한 원본 줄에 커서가 놓이며, 도형을 클릭해도 `click` 지시가 브라우저를 열지 않아야 합니다.

| 블록 | 기대값 |
| --- | --- |
| 분기·합류 | 노드 7개, 간선 6개. 시작 `A`, 끝 `F`, 고립 `I`, 순환 없음, 레이블 없는 분기 `B→C`. |
| 순환 | 노드 4개, 간선 4개. 시작 없음, 끝 `Q`, 고립 없음, 순환 `X·Y·Z`. |
| 동일 내용 복제 | 두 순환 블록 중 하나를 선택해도 다른 블록의 강조와 축척은 그대로 유지. |
| 서브그래프 | 노드 6개, 간선 3개. 시작 `OUT`, 끝 `DONE`, 고립 `SOLO`, 순환 없음(가상 노드 미표시). |

- 첫 블록에서 `B`를 선택하면 상류 `A`, 하류 `C·D·E·F`가 구분됩니다. `A → F`는 고립 `I`를 제외한 경로 강조, `F → A`는 반대 방향 안내, `A → I`는 양방향 경로 없음이 표시됩니다.
- 첫 블록은 방향을 생략했습니다. **방향 바꾸기 → 원래 방향** 전환 뒤에도 원문과 디스크 바이트가 그대로여야 합니다.

### 분기와 합류

```mermaid
%% 방향 없이 시작하는 플로차트
%%{init: {"flowchart": {"curve": "linear"}}}%%
flowchart
  A["시작 & 준비"] --> B{"분기?"}
  B --> C["성공 <b>확인</b>"]
  B -->|추가 확인| D["재시도"]
  C --> E["합류"]
  D --> E
  E --> F["종료"]
  I["단독"]
  click A href "https://example.invalid/" "브라우저가 열리면 안 됩니다"
```

### 순환과 동일 블록 격리

```mermaid
graph LR
  X --> Y
  Y --> Z
  Z --> X
  Z --> Q
```

```mermaid
graph LR
  X --> Y
  Y --> Z
  Z --> X
  Z --> Q
```

### 서브그래프 간선

```mermaid
flowchart LR
  OUT --> SG
  subgraph SG["묶음"]
    G1 --> G2
    G3
  end
  SG --> DONE
  SOLO
```

## ERD와 SQL 변환

### 다중 테이블 Mermaid ERD

ERD 도구에서 컬럼 검색(`email`), 테이블 선택·연관 강조(`USERS`), PK/UK/FK 배지, `erDiagram` 복사 및 열 정보 미지정 안내를 확인합니다.

```mermaid
erDiagram
  USERS ||--o{ ORDERS : "주문"
  ORDERS ||--o{ ORDER_ITEMS : "항목"
  PRODUCTS ||--o{ ORDER_ITEMS : "상품"

  USERS {
    bigint id PK
    varchar email UK "로그인 이메일"
    varchar name
  }
  ORDERS {
    bigint id PK
    bigint user_id FK
    varchar status
  }
  ORDER_ITEMS {
    bigint order_id PK, FK
    bigint product_id PK, FK
    int qty
  }
  PRODUCTS {
    bigint id PK
    varchar sku UK
    bigint price
  }
```

### SQL DDL → ERD 변환

다음 DDL에서 **ERD로 보기**를 누릅니다. 기본 예제에서는 `orders.user_id` 필수 외래 키의 비식별 일대다 관계를, 확장 예제에서는 한글·인용 식별자, 다중 FK, 복합 FK, 자기참조, 방언 전환과 미지원 구문(`CREATE VIEW`) 표시를 디버그 앱에서 확인합니다.

```sql title="schema-basic.sql"
CREATE TABLE users (id BIGINT PRIMARY KEY);
CREATE TABLE orders (
  id BIGINT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id)
);
```

```sql title="schema-extended.sql"
CREATE TABLE "공공"."사용자" (
  "사용자_id" BIGINT PRIMARY KEY,
  "이메일" VARCHAR(255) NOT NULL UNIQUE
);

CREATE TABLE "주문" (
  "주문_id" BIGINT PRIMARY KEY,
  "구매자_id" BIGINT NOT NULL REFERENCES "공공"."사용자"("사용자_id"),
  "검수자_id" BIGINT REFERENCES "공공"."사용자"("사용자_id"),
  "금액" NUMERIC(12, 2) NOT NULL CHECK ("금액" > 0)
);

CREATE TABLE members (
  org_id BIGINT,
  user_id BIGINT,
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE tasks (
  id BIGINT PRIMARY KEY,
  org_id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  parent_id BIGINT REFERENCES tasks(id),
  FOREIGN KEY (org_id, user_id) REFERENCES members(org_id, user_id)
);

CREATE VIEW active_orders AS SELECT * FROM "주문";
```

아래처럼 `CREATE TABLE`이 없는 일반 SQL 블록에는 **ERD로 보기** 토글이 나타나지 않아야 합니다.

```sql title="query-only.sql"
SELECT id, email FROM users WHERE active = true;
```

## 편집·검색·탭

- 읽기에서 이 문단을 더블클릭해 문구를 선택하고 **편집**이나 `Cmd/Ctrl+E`로 전환합니다. 편집 화면에서 문자열을 바꾼 뒤 실행 취소해 봅니다. **나란히 분할**에서 원문 줄과 미리보기 위치가 따라가는지 확인합니다.
- 문서 내 찾기에 `GLIDE_DEMO_42`를 입력합니다. 아래의 대소문자와 접두어 차이로 검색 옵션을 확인합니다.
- `GLIDE_DEMO_42`, `glide_demo_42`, `GLIDE_DEMO_420`.
- 빠른 열기에서 `onboarding`을 검색해 온보딩 문서를 엽니다. 이 문서에 초안을 남기고 다른 탭을 방문한 뒤 돌아와 초안과 실행 취소 기록을 확인합니다.
- 체크박스를 바꾼 다음 **변경 기록**을 열어 최초 상태와 수정 상태를 비교합니다. 저장 전·후 상태 표시를 확인합니다.

## 디버그 앱에서 이어서 확인

저장소의 `docs/VALIDATION.md`에 단계별 실행 절차가 있습니다. 프리뷰에서 편집한 내용은 시험용 모의 세션에 들어갑니다.

| 단계 | 디버그 앱에서 확인할 케이스 |
| --- | --- |
| P01 앱 셸 | `scripts/p01_acceptance.py`의 로컬·원격·누락 이미지, 루트 밖 상대 경로와 심볼릭 링크, 한글·공백 경로, 콘텐츠 정화, IPC와 탐색 차단 |
| P02 뷰어 | `scripts/p02_acceptance.py`의 앵커 앞 삽입, 앵커 삭제, 원자적 교체, 삭제·재생성, 다른 경로에서 rename, 연속 쓰기, CP949·BOM·CRLF·frontmatter, 인쇄·PDF |
| P03 편집 | 원본 바이트 보존, 저장 중 추가 입력, 탭 전환 중 저장, 충돌·복구, 읽기 전용·잠금, 클립보드 PNG, 블록·표 셀 편집, 읽기·편집 진입 |
| P04 렌더링 | 정상·오류 Mermaid 혼재, 줌과 독립적인 SVG·PNG 내보내기, 대형 문서의 캐시와 입력 지연, 작성 중 오류 억제 |
| P05 읽기 화면 | 숨김 폴더·열기 루트, 한글 앵커와 섹션 복사, 본문 폭 네 단계의 화면·인쇄·복원, 메뉴와 단축키 |
| P06 ERD | 필수·선택·유일 외래 키, 식별 관계, 복합 키, 자기참조, 같은 두 테이블의 복수 관계, 인용 식별자와 방언, 미지원 구문 |
| P07 편의·배포 | 오프라인 실행, 전체 검색 취소, 뒤로·앞으로, 세션과 OS 파일 열기, 설치기 |
| P08 연결·내보내기 | 백링크, 없는 파일·앵커, 루트 밖 링크와 이름 변경, Git 변경 여백, 이미지·Mermaid·KaTeX가 포함된 오프라인 HTML |
| P09 변경 기록 | 외부 저장 묶음, 이전 내용 복원과 실행 취소, 체크박스의 1바이트 저장과 동시 쓰기, 외부 편집기 줄 이동 |
| P10 플로차트 | 위 예제의 원문 줄·다중 블록 격리·`click` 차단 및 노드 200개에서의 강조 지연 |
| P11 탭 | 배경 탭 갱신과 충돌, 탭 20개와 캐시, 큰 초안과 실행 취소, 재시작 복원 및 일괄 갱신 |
