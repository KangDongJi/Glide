---
title: P1a 보안·이미지 검증 문서
status: test
---

# P1a 검증

> [!WARNING]
> 아래 항목 중 **아무것도 실행되면 안 됩니다.** 실행되면 버그입니다.

## 1. 스크립트 차단

<script>document.title = 'XSS-SCRIPT'</script>

<img src="x" onerror="document.title='XSS-ONERROR'">

[javascript 링크 (클릭해도 아무 일 없어야 함)](javascript:document.title='XSS-LINK')

<a href="#" onclick="document.title='XSS-ONCLICK'">onclick 링크</a>

## 2. 로컬 이미지

정상 (보여야 함): ![logo](./images/logo.png)

루트 밖 상대 경로 (차단): ![escape](../outside-secret.png)

루트 밖을 가리키는 심볼릭 링크 (차단): ![link](./images/escape-link.png)

없는 파일 (자리표시자): ![missing](./images/nope.png)

원격 이미지 (기본 차단, 배너 표시): ![remote](https://example.com/a.png)

## 3. 링크

- [한글 폴더의 문서로 이동](./한글%20폴더/문서%201.md)
- [외부 링크](https://example.com)
- [이 문서의 1번 절](#h-1-스크립트-차단)

## 4. 렌더링

- [x] 체크리스트
- [ ] 미완료

| 열 A | 열 B |
|---|---|
| ~~취소선~~ | `코드` |

수식 $a^2+b^2=c^2$
