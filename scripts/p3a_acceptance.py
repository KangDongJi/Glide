"""P3a 수용 기준 + A4 #5 CSP 실측 자동 시험 (SPEC §10 P3a, §13 #5, macOS 디버그 빌드).

검증 항목:
  ① 코드 블록 도구: highlight.js 구문 강조, 파일명(title="…"), 줄 번호, 30줄 초과 접기/펼치기, diff 색
  ② KaTeX 수식: 인라인·블록 렌더링, 오류 시 중단 없음(throwOnError:false), trust:false(javascript: 차단)
  ③ Mermaid 오류 격리(SPEC §10 P3a ①): 오류 5개 + 정상 3개 혼재 시 정상 3개 모두 표시, 오류 복사·원문 표시
  ④ Mermaid 줌 후 원본 기준 SVG/PNG 내보내기(SPEC §10 P3a ②) + 테마 캐시 + 인쇄 전 줌 리셋
  ⑤ 표 TSV/Markdown 복사 변환(§4.6)
  ⑥ 섹션 복사·앵커·접기(§5.4) — frontmatter 포함 절대 줄 번호
  ⑦ 우측 패널 목차·미니맵(§3.3) — id 중복 0, inert, 접힘 시 DOM 미생성
  ⑧ CSP 위반 0건(SPEC §13 #5) — CM6·KaTeX·highlight.js·Mermaid·svg-pan-zoom 모두 실동작
  ⑨ 변경 내역 하이라이트(§5.5)·꼬리 추적(§5.2)·작성 중 마지막 블록 유예 및 오류 깜빡임 없음(SPEC §10 P3a ④)
  ⑩ 1MB·다이어그램 30개 문서에서 캐시 적중 외부 변경 반영 < 500ms(SPEC §10 P3a ③)
"""
import atexit
import json
import os
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_BIN = ROOT / (
    "src-tauri/target/debug/md-viewer.exe"
    if os.name == "nt"
    else "src-tauri/target/debug/bundle/macos/Glide.app/Contents/MacOS/md-viewer"
)
REPORT = Path(tempfile.gettempdir()) / f"mdv-p3a-report-{os.getpid()}.json"

results = []
_proc = None


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}", flush=True)


def stop_app():
    """이 시험이 직접 띄운 프로세스 PID만 종료한다."""
    global _proc
    if _proc is not None:
        if _proc.poll() is None:
            try:
                _proc.send_signal(signal.SIGTERM)
                _proc.wait(3)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    _proc.kill()
                    _proc.wait(2)
                except OSError:
                    pass
        _proc = None


atexit.register(stop_app)


def launch(doc: Path):
    global _proc
    stop_app()
    REPORT.unlink(missing_ok=True)
    env = dict(os.environ, MDV_SELFTEST=str(REPORT))
    _proc = subprocess.Popen([str(APP_BIN), str(doc)], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    bring_to_front(_proc.pid)


def bring_to_front(pid: int):
    """직접 실행한 앱은 다른 창 뒤에 열릴 수 있고, 가려진 WKWebView는 requestAnimationFrame을 멈춘다.
    ⑪(입력 지연)·⑫(미니맵)처럼 rAF에 기대는 시험이 환경에 따라 실패하지 않도록 띄운 프로세스만 앞으로 가져온다."""
    if sys.platform != "darwin":
        return
    script = f'tell application "System Events" to set frontmost of (first process whose unix id is {pid}) to true'
    for _ in range(20):
        time.sleep(0.25)
        if subprocess.run(["osascript", "-e", script], capture_output=True).returncode == 0:
            return


def read_report():
    try:
        return json.loads(REPORT.read_text(encoding="utf-8"))
    # Windows의 보고서 교체 순간에는 파일이 잠시 없거나 읽기 잠금이 걸릴 수 있다.
    except (FileNotFoundError, PermissionError, json.JSONDecodeError):
        return None


def print_change_stages(st, write_t, stop_t):
    """외부 변경 지연 구간 분해를 출력한다 (SPEC §10 P04 ③, 디버그 빌드 보고서의 stages)."""
    if not st:
        print("    구간 분해: 보고서에 stages 없음 (디버그 빌드가 아니거나 이전 빌드)")
        return
    at = st.get("at") or {}
    def since(t):
        return round((t - stop_t) * 1000) if isinstance(t, (int, float)) else None
    print(f"    구간 분해(ms): 쓰기 소요={round((stop_t - write_t) * 1000)} "
          f"쓰기종료→원시이벤트={since(at.get('rawEvent'))} 디바운스={st.get('debounceMs')} "
          f"큐={st.get('queueMs')} 잠금={st.get('gateMs')} 읽기={st.get('readMs')}(시도 {st.get('readAttempts')}회, {st.get('byteLen')}B) "
          f"줄대응={st.get('lineMapMs')} 타임라인={st.get('timelineMs')} "
          f"렌더링={st.get('renderMs')}(파싱 {st.get('parseMs')}·출력 {st.get('formatMs')}·정화 {st.get('sanitizeMs')}) "
          f"이벤트구성={st.get('buildMs')} IPC={st.get('ipcMs')}({st.get('payloadChars')}자) "
          f"리스너→편집기={st.get('preEditorMs')} 편집기={st.get('editorMs')} DOM={st.get('domMs')}")


def wait_report(pred, timeout=25.0):
    end = time.time() + timeout
    while time.time() < end:
        r = read_report()
        if r is not None and pred(r):
            return r
        time.sleep(0.05)
    return read_report()


def build_core_md():
    long_py = "\n".join(f"x_{i} = {i} * 2" for i in range(1, 41))
    return f"""---
title: P3a 종합 검증
status: review
---

# P3a 종합 문서

## 코드 블록

```rust title="src/main.rs"
fn main() {{
    let x = 42;
    println!("{{}}", x);
}}
```

```python
{long_py}
```

```diff
-old line
+new line
 context
```

## 수식

인라인 $a^2 + b^2 = c^2$ 와 잘못된 수식 $\\unknowncmd{{x}}$ 그리고 차단 대상 $\\href{{javascript:alert(1)}}{{click}}$.

$$
\\int_0^\\infty e^{{-x}} dx = 1
$$

## Mermaid 오류 격리

```mermaid
graph TD
  A[시작] --> B[처리]
  B --> C[완료]
```

```mermaid
graph TD
  A --> --> --> BAD_1
```

```mermaid
sequenceDiagram
  Client->>Server: 요청
  Server-->>Client: 응답
```

```mermaid
flowchart LR
  [깨진 구문 2
```

```mermaid
erDiagram
  USER ||--o{{ ORDER : places
```

```mermaid
graph TD
  X ---|unclosed 3
```

```mermaid
sequenceDiagram
  A -->>--> B : broken 4
```

```mermaid
notARealDiagramType
  foo bar 5
```

## 표와 섹션

| 항목 | 값 |
|:--|--:|
| A | 10 |
| B | 20 |

### 하위 절

섹션 끝 문단.
"""


def build_perf_md():
    # ~1MB 문서 + 서로 다른 Mermaid 다이어그램 30개 (SPEC §10 P3a ③)
    parts = ["# 성능 검증 문서\n\n"]
    filler = ("성능 시험용 기술 문서 문단입니다. 아키텍처 설계와 캐시 일관성, 외부 변경 반영 지연을 측정합니다. " * 14) + "\n\n"
    for i in range(30):
        parts.append(f"## 절 {i + 1}\n\n")
        parts.append(filler * 16)
        parts.append(f"```mermaid\ngraph LR\n  S{i}[서비스 {i}] --> D{i}[저장소 {i}]\n```\n\n")
    text = "".join(parts)
    # 1MB 이상 보장
    while len(text.encode("utf-8")) < 1_024_000:
        text += filler
    return text


def main():
    with tempfile.TemporaryDirectory(prefix="mdv-p3a-") as tmp:
        ws = Path(tmp)

        # --- 1. p3a-core.md ---
        core = ws / "p3a-core.md"
        core.write_text(build_core_md(), encoding="utf-8")
        launch(core)
        r = wait_report(lambda x: x.get("phase") == "p3a-core", 30.0)
        if not r:
            check("p3a-core 보고서 수신", False, "시간 초과")
            stop_app()
            return finish()

        code = r.get("code") or {}
        check("① 코드 블록 구문 강조·파일명·줄 번호·접기·diff",
              code.get("rustTitle") == "src/main.rs"
              and code.get("rustHighlighted") is True
              and code.get("rustLineNumbers") == 4
              and code.get("longFoldedBefore") is True
              and code.get("longFoldedAfter") is False
              and code.get("diffAdd") == 1
              and code.get("diffDel") == 1,
              str(code))

        katex = r.get("katex") or {}
        check("② KaTeX 수식 렌더링·오류 허용·trust:false",
              katex.get("total", 0) >= 4 and katex.get("rendered") == katex.get("total") and katex.get("jsHref") == 0,
              str(katex))

        mm = r.get("mermaid") or {}
        check("③ Mermaid 오류 5개 격리·정상 3개 렌더링 (SPEC §10 P3a ①)",
              mm.get("okCount") == 3 and mm.get("errCount") == 5
              and mm.get("errHasCopyBtn") is True and mm.get("errHasSource") is True,
              f"ok={mm.get('okCount')} err={mm.get('errCount')}")

        ze = mm.get("zoomExport") or {}
        check("④ Mermaid 줌 후 원본 기준 SVG/PNG 내보내기·테마 캐시·인쇄 리셋 (SPEC §10 P3a ②)",
              ze.get("svgHasViewBox") is True
              and ze.get("sameSizeAfterZoom") is True
              and ze.get("pngWidth", 0) > 10 and ze.get("pngHeight", 0) > 10 and ze.get("pngBytes", 0) > 100
              and mm.get("printResetOk") is True
              and mm.get("cacheAfterOpposite", 0) > mm.get("cacheBeforeTheme", 0)
              and mm.get("cacheAfterBack") == mm.get("cacheAfterOpposite"),
              f"png={ze.get('pngWidth')}x{ze.get('pngHeight')}({ze.get('pngBytes')}B) sameAfterZoom={ze.get('sameSizeAfterZoom')} cache={mm.get('cacheBeforeTheme')}->{mm.get('cacheAfterOpposite')}->{mm.get('cacheAfterBack')} reset={mm.get('printResetOk')}")

        tbl = r.get("table") or {}
        check("⑤ 표 TSV·Markdown 복사 변환 (§4.6)",
              tbl.get("hasWrap") is True
              and tbl.get("tsv") == "항목\t값\nA\t10\nB\t20"
              and "| :--- | ---: |" in tbl.get("md", ""),
              repr(tbl.get("tsv")))

        sec = r.get("section") or {}
        check("⑥ 섹션 복사(절대 줄 번호)·앵커·접기 (§5.4)",
              sec.get("md", "").startswith("## 코드 블록") and "```diff" in sec.get("md", "")
              and sec.get("anchorId", "").startswith("h-")
              and sec.get("foldedCount", 0) >= 3,
              f"anchor={sec.get('anchorId')} folded={sec.get('foldedCount')}")

        rp = r.get("rightPanel") or {}
        check("⑦ 우측 패널 목차·미니맵 id 분리·접힘 시 미생성 (§3.3)",
              rp.get("tocItems", 0) >= 6 and rp.get("mmDupIds") == 0
              and rp.get("mmInert") is True and rp.get("mmClearedWhenHidden") is True
              and len(set(rp.get("minimapPref") or [])) == 1,  # 시험 전후 저장값 동일
              str(rp))

        csp = r.get("cspViolations") or []
        check("⑧ CSP script-src 'self' 위반 0건 + CM6 로드 (SPEC §13 #5)",
              r.get("cmLoaded") is True and len(csp) == 0,
              f"cm={r.get('cmLoaded')} violations={csp}")

        # --- 2. p3a-diff.md (Diff 하이라이트 + 꼬리 추적 + 작성 중 마지막 블록 유예) ---
        diff_doc = ws / "p3a-diff.md"
        diff_doc.write_text("# 변경 시험\n\n첫째 문단입니다.\n\n둘째 문단입니다.\n\n" + "패딩 문단입니다.\n\n" * 40, encoding="utf-8")
        launch(diff_doc)
        r = wait_report(lambda x: x.get("phase") == "ready", 15.0)
        if not r:
            check("p3a-diff 준비", False, "시간 초과")
        else:
            # 1) 수정 + 추가
            diff_doc.write_text("# 변경 시험\n\n수정된 첫째 문단입니다.\n\n둘째 문단입니다.\n\n" + "패딩 문단입니다.\n\n" * 40 + "새로 추가된 끝 문단입니다.\n", encoding="utf-8")
            r1 = wait_report(lambda x: x.get("changes", 0) >= 1, 10.0) or {}
            check("⑨ 변경 하이라이트(추가·변경·F7 포커스)·꼬리 추적 (§5.2, §5.5)",
                  r1.get("chgMod", 0) >= 1 and r1.get("chgAdd", 0) >= 1
                  and r1.get("chgFocus", 0) == 1 and r1.get("atBottom") is True,
                  f"add={r1.get('chgAdd')} mod={r1.get('chgMod')} focus={r1.get('chgFocus')} bottom={r1.get('atBottom')}")

            # 2) 연속 쓰기 중 마지막 블록에 미완성 Mermaid → 오류 깜빡임 없이 '작성 중' 유예 (SPEC §10 P3a ④)
            saw_deferred_no_err = False
            saw_writing_err_flash = False
            base_txt = diff_doc.read_text(encoding="utf-8")
            for k in range(1, 10):
                partial = base_txt + f"\n진행 줄 {k}\n\n```mermaid\ngraph TD\n  A -->\n"
                diff_doc.write_text(partial, encoding="utf-8")
                time.sleep(0.32)
                cur = read_report() or {}
                if cur.get("writing"):
                    if cur.get("mermaidErr", 0) > 0:
                        saw_writing_err_flash = True
                    if cur.get("mermaidWriting", 0) >= 1 and cur.get("mermaidErr", 0) == 0:
                        saw_deferred_no_err = True
            # 쓰기 종료 후 완성된 다이어그램으로 마무리 → 작성 중 해제 후 정상 렌더링 확정
            diff_doc.write_text(base_txt + "\n진행 완료\n\n```mermaid\ngraph TD\n  A --> B\n```\n", encoding="utf-8")
            r_done = wait_report(lambda x: x.get("writing") is False and x.get("mermaidOk", 0) >= 1, 10.0) or {}
            check("⑩ 작성 중 마지막 Mermaid 유예·오류 깜빡임 없음 → 완료 후 정상 확정 (SPEC §10 P3a ④)",
                  saw_deferred_no_err and not saw_writing_err_flash and r_done.get("mermaidOk", 0) >= 1 and r_done.get("mermaidErr", 0) == 0,
                  f"deferred={saw_deferred_no_err} flash={saw_writing_err_flash} finalOk={r_done.get('mermaidOk')} finalErr={r_done.get('mermaidErr')}")

        # --- 3. p3a-perf.md (1MB + 30 Mermaid 다이어그램, 캐시 적중 < 500ms) ---
        perf_doc = ws / "p3a-perf.md"
        perf_text = build_perf_md()
        perf_bytes = len(perf_text.encode("utf-8"))
        perf_doc.write_text(perf_text, encoding="utf-8")
        launch(perf_doc)
        next_focus_at = 0.0

        def perf_ready(report):
            nonlocal next_focus_at
            phase = report.get("phase")
            if (sys.platform == "darwin" and phase == "p04-perf-background"
                    and _proc is not None and _proc.poll() is None and time.monotonic() >= next_focus_at):
                print("    비활성 시험 창을 전면으로 가져옵니다.", flush=True)
                bring_to_front(_proc.pid)
                next_focus_at = time.monotonic() + 1.0
            return phase == "ready"

        r_init = wait_report(perf_ready, 40.0) or {}
        if r_init.get("phase") != "ready":
            check("⑪ 1MB·30다이어그램 초기 로드", False, f"초기 로드 실패: {r_init}")
        else:
            il = r_init.get("inputLatency") or {}
            p95_ms = il.get("p95Ms")
            check("⑪-a 1MB·다이어그램 30개 편집기 입력 지연 p95 < 50ms (SPEC §10 P3a ③)",
                  p95_ms is not None and p95_ms < 50,
                  f"size={perf_bytes//1024}KB median={il.get('medianMs')}ms p95={p95_ms}ms max={il.get('maxMs')}ms")

            # 외부 변경 1건 추가 → 30개 다이어그램 모두 캐시 적중, UI 반영 domMs < 500ms (종단 간 wallMs 별도 기록)
            write_t = time.time()
            perf_doc.write_text(perf_text + "\n마지막에 추가한 한 줄.\n", encoding="utf-8")
            stop_t = time.time()
            r_chg = wait_report(lambda x: x.get("phase") == "change" and x.get("changes", 0) >= 1, 10.0) or {}
            stats = r_chg.get("stats") or {}
            dom_ms = r_chg.get("domMs")
            wall_ms = round((r_chg["renderedAt"] - stop_t) * 1000) if isinstance(r_chg.get("renderedAt"), (int, float)) else None
            since_emit_ms = r_chg.get("totalMs")
            to_emit_ms = wall_ms - since_emit_ms if wall_ms is not None and since_emit_ms is not None else None
            check("⑪-b 1MB·다이어그램 30개 외부 변경 UI 반영 < 500ms (캐시 적중, SPEC §10 P3a ③)",
                  stats.get("cacheHits") == 30 and dom_ms is not None and dom_ms < 500 and (wall_ms is not None and wall_ms < 1000),
                  f"size={perf_bytes//1024}KB init={r_init.get('initialMs')}ms cacheHits={stats.get('cacheHits')}/30 "
                  f"dom={dom_ms}ms wall={wall_ms}ms writeToEmit={to_emit_ms}ms")
            print_change_stages(r_chg.get("stages"), write_t, stop_t)

        # --- 4. p3a-minimap.md (2단계: 미니맵 스크롤바 조작 — 클릭 가운데 정렬, 끌기, 휠, 긴 문서 가시성, 접근성) ---
        mm_doc = ws / "p3a-minimap.md"
        mm_sections = ["# 미니맵 긴 문서 스크롤 시험\n\n"]
        for i in range(1, 75):
            mm_sections.append(f"## 섹션 {i}\n\n")
            mm_sections.append(
                f"섹션 {i}의 본문 문단입니다. 미니맵이 패널 높이보다 훨씬 길어지도록 충분한 분량을 채워 "
                "VS Code 방식 슬라이딩과 뷰포트 상자 가시성, 클릭 가운데 정렬, 연속 끌기, 휠 스크롤을 검증합니다.\n\n"
            )
            mm_sections.append(f"```text\nline {i}-1\nline {i}-2\nline {i}-3\nline {i}-4\n```\n\n")
        mm_doc.write_text("".join(mm_sections), encoding="utf-8")
        launch(mm_doc)
        r_mm = wait_report(lambda x: x.get("phase") == "p3a-minimap", 25.0) or {}
        if r_mm.get("phase") != "p3a-minimap":
            check("⑫ 미니맵 스크롤바 조작 보고서 수신", False, f"시간 초과: {r_mm}")
        else:
            a11y = r_mm.get("a11y") or {}
            ld = r_mm.get("longDoc") or {}
            ck = r_mm.get("click") or {}
            dg = r_mm.get("drag") or {}
            wh = r_mm.get("wheel") or {}
            csp_mm = r_mm.get("cspViolations") or []
            check("⑫ 미니맵 스크롤바 조작(클릭 가운데 정렬·연속 끌기·휠·긴 문서 가시성·꼬리 추적 해제·접근성, SPEC §3.3)",
                  a11y.get("surfaceAriaHidden") is True
                  and a11y.get("cloneInert") is True
                  and a11y.get("focusableInSurface") == 0
                  and ld.get("vpVisibleAtBottom") is True
                  and ld.get("trackShiftedAtBottom") is True
                  and ck.get("clickCenteredOk") is True
                  and dg.get("draggingDuringHold") is True
                  and dg.get("draggingAfterUp") is False
                  and dg.get("outsideDragContinuous") is True
                  and dg.get("thumbDragContinuous") is True
                  and dg.get("tailAutoDisabledOnDragUp") is True
                  and wh.get("prevented") is True
                  and (wh.get("wheelDelta") or 0) >= 200
                  and len(set(r_mm.get("minimapPref") or [])) == 1  # 시험 전후 저장값 동일
                  and len(csp_mm) == 0,
                  f"pref={r_mm.get('minimapPref')} click={ck} drag={dg} wheel={wh} long={ld} a11y={a11y} csp={len(csp_mm)}")

        stop_app()
        REPORT.unlink(missing_ok=True)
    finish()


def finish():
    failed = [r for r in results if not r[1]]
    print(f"\n결과: {len(results) - len(failed)}/{len(results)} 통과")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
