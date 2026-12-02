# 내장 프론트엔드 라이브러리 (SPEC §1.2)

npm·Node를 쓰지 않고 공식 배포본을 내려받아 `ui/vendor/`에 고정한다. 오프라인에서 직접 불러온다.

## 주요 번들

| 라이브러리 | 파일 | 버전 | 출처 URL | 크기 (bytes) | SHA-256 | 라이선스 |
|---|---|---|---|---:|---|---|
| CodeMirror 6 | `codemirror.bundle.js` | `6.0.2` (ES2022) | `https://esm.sh/codemirror@6.0.2/es2022/codemirror.bundle.mjs` | 386,939 | `4ddc0b38ce582b5d4c851c9f8764100403cd7a2e85ce9af35a4dc005381d543c` | MIT (`CodeMirror-LICENSE`) |
| Mermaid | `mermaid/mermaid.min.js` | `11.17.2` | `https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js` | 3,572,661 | `581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8` | MIT (`mermaid/LICENSE`) |
| svg-pan-zoom | `svg-pan-zoom/svg-pan-zoom.min.js` | `3.6.2` | `https://cdn.jsdelivr.net/npm/svg-pan-zoom@3.6.2/dist/svg-pan-zoom.min.js` | 29,784 | `9c8fc41b3359e699990766dd7a943595d234a80c880a90dfc14b920a273b99d8` | BSD-2-Clause (`svg-pan-zoom/LICENSE`) |
| highlight.js | `highlight/highlight.min.js` | `11.12.0` (`@highlightjs/cdn-assets`, common 37언어) | `https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.12.0/highlight.min.js` | 129,254 | `8ab71eb09c51f501e5e25157d9cff100e46cc29bcbfc744d0b746d451fca7f53` | BSD-3-Clause (`highlight/LICENSE`) |
| KaTeX (JS) | `katex/katex.min.js` | `0.19.1` | `https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.js` | 273,081 | `fa140498b8cfc8302cbe5e7cb1bdbc1f952bc38b3fa258ede09e73edbf9a74bc` | MIT (`katex/LICENSE`) |
| KaTeX (CSS) | `katex/katex.min.css` | `0.19.1` | `https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.min.css` | 24,793 | `00e0b094171b07f58422075f469b4feac2b2f7bce1aeec943c08da4d697f4dcf` | MIT (`katex/LICENSE`) |

- **Mermaid 보안 패치 근거 (SPEC §13 #3)**: `GHSA-7rqq-prvp-x9jh`(CVE-2025-54881)은 `11.10.0`에서 수정되었고, 후속 공지(`GHSA-rhh3-jpg6-66xh` 등 9건)가 `11.15.0`·`11.16.1`에서 수정되어 11.x 최신 안정판 `11.17.2`로 고정했다.

## KaTeX 폰트 (`katex@0.19.1`, `woff2` 20종)

출처: `https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/fonts/<파일명>` · 라이선스: MIT (`katex/LICENSE`)

| 파일 | SHA-256 |
|---|---|
| `katex/fonts/KaTeX_AMS-Regular.woff2` | `0cdd387c9590a1a9f9794560022dbb59654a7d86f187aa0c81495ad42d3a7308` |
| `katex/fonts/KaTeX_Caligraphic-Bold.woff2` | `de7701e42cf1f4cf0b766c03fb27977207eee2f4fd5d76fa82188406da43ea4c` |
| `katex/fonts/KaTeX_Caligraphic-Regular.woff2` | `5d53e70ad607c2352162dec9e0923fb54ecdafaccbf604cd8dcf7d00facb989b` |
| `katex/fonts/KaTeX_Fraktur-Bold.woff2` | `74444efd593c005e3f4573b44524704c0af0a937fe911cca9e94068d0d140d3f` |
| `katex/fonts/KaTeX_Fraktur-Regular.woff2` | `51814d270d06ff0255dba0799994fa4d8c84d11f09951d47595f4abb1f3602dc` |
| `katex/fonts/KaTeX_Main-Bold.woff2` | `0f60d1b897938ec918c8ce073092411baf9438f6739465693ff18b0f9d20b021` |
| `katex/fonts/KaTeX_Main-BoldItalic.woff2` | `99cd42a3c072d918f2f44984a807cf7aa16e13545fd0875fc07c6c65f99e715b` |
| `katex/fonts/KaTeX_Main-Italic.woff2` | `97479ca6cce906abc961ecac96faa5f9ca2e61b8e7670d475826bcdee9a7c267` |
| `katex/fonts/KaTeX_Main-Regular.woff2` | `c2342cd8b869e01752a9321dc17213fc40d4d04c79688c1d43f2cf316abd7866` |
| `katex/fonts/KaTeX_Math-BoldItalic.woff2` | `dc47344dbb6cb5b655c8460d561f4df5f501b90c804ad3c6cec65fe322351ab1` |
| `katex/fonts/KaTeX_Math-Italic.woff2` | `7af58c5ec8f132a2ddde9027c6d7814decce4d3b822a11192a42a20e2e973264` |
| `katex/fonts/KaTeX_SansSerif-Bold.woff2` | `e99ae51144bf1232efcc1bfe5add36262c6866b0faab24fa75740e1b98577a62` |
| `katex/fonts/KaTeX_SansSerif-Italic.woff2` | `00b26ac825e2095056396e0553b8ac26d3f8ad158c3826e28b4c45b385c4714a` |
| `katex/fonts/KaTeX_SansSerif-Regular.woff2` | `68e8c73ef42afd3ccec58bf0fba302cce448938e7fc020a5e31f8a952eee1342` |
| `katex/fonts/KaTeX_Script-Regular.woff2` | `036d4e95149b69ff9bcc0cd55771efeb25ffa3947293e69acd78d5ac328c684b` |
| `katex/fonts/KaTeX_Size1-Regular.woff2` | `6b47c40166b6dbe21a5dfca7718413f2147fd2399be1ba605d8ad39cedf25dfe` |
| `katex/fonts/KaTeX_Size2-Regular.woff2` | `d04c54219f9eaec6d4d4fd42dfb28785975a4794d6b2fc71e566b9cd6db842dd` |
| `katex/fonts/KaTeX_Size3-Regular.woff2` | `73d591271b1604960cb10bb90fee021670af7297017e0e98480b332d11f51995` |
| `katex/fonts/KaTeX_Size4-Regular.woff2` | `a4af7d414440a1c1790825cfb700cf9cf43b0f2c4b04f0ebc523011ad9853ec0` |
| `katex/fonts/KaTeX_Typewriter-Regular.woff2` | `71d517d67827787cfabdf186914cc3358eda539e37931941f2b2fd4a21f68c0b` |
