---
title: 결제 서비스 아키텍처 설계서
status: review
owner: platform-team
tags: [payments, kafka, postgres]
updated: 2026-12-01
---

# 결제 서비스 아키텍처 설계서

결제 요청을 받아 PG사 승인, 원장 기록, 정산 이벤트 발행까지 처리하는 **결제 서비스**의 구조를 정리합니다. 이 문서는 AI 에이전트가 초안을 작성하고 플랫폼 팀이 검토 중입니다.

> [!NOTE]
> 모든 금액은 `BIGINT`(원 단위)로 저장하며, 부동소수점 타입은 사용하지 않습니다.

## 1. 목표와 비목표

- [x] 결제 승인 p99 지연 300ms 이하
- [x] 멱등 키 기반 중복 결제 방지
- [ ] 다중 통화 지원 (2027 H1)
- [ ] 부분 환불 자동화

## 2. 구성 요소

| 구성 요소 | 역할 | 기술 | 소유 팀 |
|:--|:--|:--|:--:|
| `payment-api` | 결제 요청 수신, 멱등 처리 | Rust · axum | 플랫폼 |
| `ledger` | 이중 기입 원장 | PostgreSQL 16 | 정산 |
| `settlement-worker` | 정산 이벤트 처리 | Kafka consumer | 정산 |
| `pg-gateway` | PG사 연동 어댑터 | Rust · reqwest | 플랫폼 |

![로고](../images/logo.png)

## 3. 결제 승인 흐름

1. 클라이언트가 `Idempotency-Key` 헤더와 함께 `POST /payments`를 호출합니다.
2. `payment-api`가 멱등 키를 Redis에 `SET NX`로 선점합니다.
3. PG사 승인 후 원장에 차변·대변을 **한 트랜잭션**으로 기록합니다.

```rust title="src/handlers/pay.rs"
pub async fn create_payment(
    State(app): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<PaymentRequest>,
) -> Result<Json<Payment>, ApiError> {
    let key = idempotency_key(&headers)?;
    if let Some(done) = app.idem.get(&key).await? {
        return Ok(Json(done)); // 이미 처리된 요청
    }
    let approval = app.pg.approve(&req).await?;
    let payment = app.ledger.record(&req, &approval).await?;
    app.idem.put(&key, &payment).await?;
    Ok(Json(payment))
}
```

> [!WARNING]
> PG 승인 성공 후 원장 기록이 실패하면 **승인 취소(void)** 를 반드시 호출해야 합니다. 재시도 큐에서 최대 5회 시도합니다.

### 3.1 상태 전이

결제 상태는 `PENDING → APPROVED → SETTLED` 순으로 전이하며, 실패 시 `FAILED` 또는 `VOIDED`가 됩니다. 수수료 계산식은 $fee = \lfloor amount \times r \rfloor$ 입니다.

> [!TIP]
> 상태 전이는 `UPDATE ... WHERE status = $expected`로 낙관적 잠금을 겁니다.

## 4. 데이터 모델

```sql
CREATE TABLE payments (
  id          BIGINT PRIMARY KEY,
  merchant_id BIGINT NOT NULL REFERENCES merchants(id),
  amount      BIGINT NOT NULL CHECK (amount > 0),
  status      TEXT   NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

## 5. 운영

- 대시보드: Grafana `payments/overview`
- 알림 기준: 승인 실패율 2% 초과 5분 지속[^1]
- 관련 결정: [ADR-007 멱등 키 저장소](./adr/007-idempotency.md)

> [!CAUTION]
> 원장 테이블에는 `DELETE` 권한을 어떤 서비스 계정에도 부여하지 않습니다.

[^1]: 야간 배치 시간(02:00–03:00)은 기준에서 제외합니다.
