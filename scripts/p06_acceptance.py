"""P06 ERD 수용 시험 (SPEC §4.7, §10 P06 ①~⑨, macOS·Windows 디버그 빌드).

검증 항목:
  ① 직접 ```mermaid erDiagram 블록: ERD 도구(컬럼 검색, 테이블 선택·연관 강조, 컬럼 상세 PK/UK/관계, erDiagram 복사)
  ② 완료 기준 ⑨: 모호한 매핑(정규화 키 충돌) 시 그림·상세는 유지하고 연관 강조만 비활성화
  ③ ```sql CREATE TABLE 블록 "ERD로 보기" 토글 + 일반 SELECT SQL 블록 미표시:
     한글·인용 식별자, 복합 FK 1관계, 자기참조, 같은 두 테이블 사이 FK 2개, 미지원 구문 표시
  ④ 방언별 PK NULL 판정 (PostgreSQL `||--o|` vs SQLite `|o--o|`)
  ⑤ CSP 위반 0건
"""
from __future__ import annotations

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import AcceptanceRunner, temporary_workspace


def build_p06_md() -> str:
    return """# P06 ERD 검증

## 1. 직접 erDiagram 블록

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
  }
  ORDER_ITEMS {
    bigint order_id PK, FK
    bigint product_id PK, FK
    int qty
  }
  PRODUCTS {
    bigint id PK
    varchar sku UK
  }
```

## 2. 모호한 매핑 시험 (완료 기준 ⑨: USER_ID vs USERID)

```mermaid
erDiagram
  USER_ID ||--o{ LOGS : "a"
  USERID ||--o{ LOGS : "b"
  USER_ID {
    bigint id PK
  }
  USERID {
    bigint id PK
  }
  LOGS {
    bigint id PK
  }
```

## 3. SQL DDL → ERD 변환 (한글·인용·복합FK·자기참조·다중FK·미지원)

```sql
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

## 4. 방언별 PK NULL 판정 (PostgreSQL vs SQLite)

```sql
CREATE TABLE users (id INTEGER PRIMARY KEY);
CREATE TABLE profiles (user_id INT PRIMARY KEY REFERENCES users(id));
```

## 5. CREATE TABLE 없는 일반 SQL (토글 미표시)

```sql
SELECT id, email FROM users WHERE active = true;
```
"""


def main():
    runner = AcceptanceRunner("p06")

    with temporary_workspace("mdv-p06-", on_exit=runner.stop_app) as ws:
        doc = ws / "p3b-erd.md"
        doc.write_text(build_p06_md(), encoding="utf-8")
        runner.launch_doc(doc)
        r = runner.wait_report(lambda x: x.get("phase") == "p3b-erd", timeout=25.0)
        if not r:
            runner.check("p3b-erd 보고서 수신", False, "시간 초과")
            runner.finish()

        d = r.get("direct") or {}
        runner.check(
            "① 직접 erDiagram 도구(컬럼 검색·테이블 선택·연관 강조·상세 PK/UK/관계·복사)",
            d.get("tableCount") == 4
            and d.get("relCount") == 3
            and d.get("highlightEnabled") is True
            and d.get("searchHits") == ["USERS"]
            and d.get("hitNodes") == 1
            and (d.get("dimNodes") or 0) >= 2
            and d.get("detailTitle") == "USERS"
            and d.get("pkBadges") == 1
            and d.get("ukBadges") == 1
            and d.get("relRows") == 1
            and d.get("hasCopyMermaidBtn") is True,
            str(d),
        )

        amb = r.get("ambiguous") or {}
        runner.check(
            "② 완료 기준 ⑨: 모호한 매핑이면 강조만 꺼지고 그림·상세는 유지",
            amb.get("svgRendered") is True
            and amb.get("highlightEnabled") is False
            and amb.get("hasWarnNote") is True
            and amb.get("focusClassApplied") is False
            and bool(amb.get("detailTitle")),
            str(amb),
        )

        sql = r.get("sqlDdl") or {}
        names = sql.get("tableNames") or []
        cards = sql.get("relCards") or []
        runner.check(
            "③ SQL DDL → ERD 토글(한글·인용 식별자, 복합FK 1관계, 비식별 점선(..), 자기참조·다중FK, 미지원 표시, 일반 SELECT 미토글)",
            sql.get("plainSqlPresent") is True
            and sql.get("hasPlainSqlToggle") is False
            and sql.get("svgRendered") is True
            and "공공.사용자" in names
            and "주문" in names
            and sql.get("compositeRelCols") == ["org_id", "user_id"]
            and len(cards) == 4
            and cards.count("||..o{") == 2
            and cards.count("|o..o{") == 2
            and (sql.get("unsupCount") or 0) >= 2,
            str(sql),
        )

        runner.check(
            "④ 방언별 식별 PK NULL 판정 (PostgreSQL ||--o| vs SQLite |o--o|)",
            sql.get("pgCardi") == "||--o|" and sql.get("sqliteCardi") == "|o--o|",
            f"pg={sql.get('pgCardi')} sqlite={sql.get('sqliteCardi')}",
        )

        csp = r.get("cspViolations") or []
        runner.check("⑤ CSP 위반 0건", len(csp) == 0, f"violations={csp}")

    runner.finish()


if __name__ == "__main__":
    main()
