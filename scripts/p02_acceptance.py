"""P02 뷰어 코어 수용 시험 (SPEC §10 P02, macOS·Windows 디버그 빌드).

앱을 MDV_SELFTEST 모드로 실행하고, 파일을 외부에서 바꾼 뒤 앱이 기록한 보고서로 판정한다.
  ① 보던 문단 앞에 20줄 삽입  → 같은 문단이 최상단에 유지
  ② 보던 블록 삭제           → 다음 블록이 최상단
  ③ 원자적 교체 저장(rename)  → 최상단 유지
  ④ 삭제 후 재생성·타 디렉터리 rename·Missing 해제·연속 쓰기(기본 20초, `--burst-seconds 120`)
  ⑤ CP949 / UTF-8 BOM+CRLF / frontmatter 문서 표시

사용법: python3 -I scripts/p02_acceptance.py [--burst-seconds 120]
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from acceptance_lib import AcceptanceRunner, temporary_workspace


def paragraphs(n_from: int, n_to: int) -> str:
    return "".join(
        f"문단 {i} 내용입니다. 스크롤 앵커 시험용 긴 문장을 여러 번 반복합니다. " * 3 + "\n\n"
        for i in range(n_from, n_to + 1)
    )


def anchor_doc() -> str:
    return "# 앵커 시험 문서\n\n" + paragraphs(1, 120)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--burst-seconds", type=float, default=20.0)
    args = ap.parse_args()

    runner = AcceptanceRunner("p02")

    with temporary_workspace("mdv-p02-", on_exit=runner.stop_app) as root:
        ws = root / "workspace"
        ws.mkdir()
        doc = ws / "anchor.md"
        doc.write_text(anchor_doc(), encoding="utf-8")

        runner.launch_doc(doc)
        r = runner.wait_report(lambda x: x.get("phase") == "ready", timeout=15.0)
        if not r or not r.get("top"):
            runner.check("준비", False, f"보고서 없음: {r}")
            runner.finish()
        ref = r["top"]["text"]
        runner.check("준비: 60번째 문단을 최상단에", "문단 60 " in ref, ref[:20])

        def change_and_wait(n, mutate, label, expect):
            mutate()
            rep = runner.wait_report(lambda x: x.get("changes", 0) >= n, timeout=10.0)
            top = (rep or {}).get("top") or {}
            runner.check(label, expect in top.get("text", ""), f"최상단: {top.get('text', '')[:24]!r}")
            return rep

        # ① 앞에 20줄 삽입
        def insert_before():
            text = doc.read_text(encoding="utf-8")
            head, rest = text.split("\n\n", 1)
            doc.write_text(head + "\n\n" + "".join(f"삽입된 줄 {i}\n\n" for i in range(20)) + rest, encoding="utf-8")
        change_and_wait(1, insert_before, "① 앞에 20줄 삽입 → 같은 문단 유지", "문단 60 ")

        # ② 보던 블록 삭제
        def delete_anchor():
            text = doc.read_text(encoding="utf-8")
            block = "문단 60 내용입니다." + text.split("문단 60 내용입니다.", 1)[1].split("\n\n", 1)[0] + "\n\n"
            doc.write_text(text.replace(block, "", 1), encoding="utf-8")
        change_and_wait(2, delete_anchor, "② 보던 블록 삭제 → 다음 블록", "문단 61 ")

        # ③ 원자적 교체 (임시 파일 + rename, 편집기 저장 방식)
        def atomic_replace():
            text = doc.read_text(encoding="utf-8") + "끝에 추가된 문단\n"
            tmp = doc.with_name(".anchor.md.tmp")
            tmp.write_text(text, encoding="utf-8")
            os.replace(tmp, doc)
        change_and_wait(3, atomic_replace, "③ 원자적 교체 → 유지", "문단 61 ")

        def wait_converged(stop_t, before_changes, pred, timeout=3.0):
            while time.time() - stop_t < timeout:
                rep = runner.read_report() or {}
                if rep.get("changes", 0) > before_changes and pred(rep):
                    poll_at = time.time()
                    rendered_at = rep.get("renderedAt")
                    app_lat = (rendered_at - stop_t) if isinstance(rendered_at, (int, float)) else (poll_at - stop_t)
                    return rep, app_lat, poll_at - stop_t
                time.sleep(0.01)
            return runner.read_report() or {}, None, None

        # ④-b 삭제 후 새로 만들기 (unlink → 100ms → 새 파일): §6.2 재시도 창 안에 흡수
        r_prev = runner.read_report() or {}
        ch_b = r_prev.get("changes", 0)
        miss_b = r_prev.get("missingCount", 0)
        marker_b = "삭제 후 재생성 확인 문단"
        text_b = doc.read_text(encoding="utf-8") + f"\n{marker_b}\n"
        doc.unlink()
        time.sleep(0.1)
        doc.write_text(text_b, encoding="utf-8")
        stop_b = time.time()
        r_b, lat_b, poll_b = wait_converged(stop_b, ch_b, lambda rep: (rep.get("tail") or "").endswith(marker_b))
        time.sleep(0.45)  # 보정(rAF·300ms) 이후 최종 스크롤과 missing 여부 확인
        r_b_final = runner.read_report() or r_b
        top_b = (r_b_final.get("top") or {}).get("text", "")
        no_miss_b = r_b_final.get("missingCount", 0) == miss_b and not r_b_final.get("missing")
        ok_b = "문단 61 " in top_b and lat_b is not None and lat_b <= 1.0 and no_miss_b
        runner.check(
            "④-b 삭제 후 100ms 뒤 재생성 → 유지·1초 수렴·missing 미발생",
            ok_b,
            f"app={lat_b:.2f}s(poll={poll_b:.2f}s) miss={r_b_final.get('missingCount', 0) - miss_b} 최상단={top_b[:18]!r}"
            if lat_b is not None else f"미수렴 miss={r_b_final.get('missingCount', 0) - miss_b}",
        )

        # ④-c 다른 디렉터리의 임시 파일을 rename으로 옮겨오기
        r_prev = runner.read_report() or {}
        ch_c = r_prev.get("changes", 0)
        miss_c = r_prev.get("missingCount", 0)
        marker_c = "다른 디렉터리에서 rename으로 이동된 문단"
        other_dir = root / "other-dir"
        other_dir.mkdir()
        staged = other_dir / "staged.tmp"
        staged.write_text(doc.read_text(encoding="utf-8") + f"\n{marker_c}\n", encoding="utf-8")
        os.replace(staged, doc)
        stop_c = time.time()
        r_c, lat_c, poll_c = wait_converged(stop_c, ch_c, lambda rep: (rep.get("tail") or "").endswith(marker_c))
        time.sleep(0.45)
        r_c_final = runner.read_report() or r_c
        top_c = (r_c_final.get("top") or {}).get("text", "")
        no_miss_c = r_c_final.get("missingCount", 0) == miss_c and not r_c_final.get("missing")
        ok_c = "문단 61 " in top_c and lat_c is not None and lat_c <= 1.0 and no_miss_c
        runner.check(
            "④-c 다른 디렉터리 임시 파일 rename → 유지·1초 수렴·missing 미발생",
            ok_c,
            f"app={lat_c:.2f}s(poll={poll_c:.2f}s) miss={r_c_final.get('missingCount', 0) - miss_c} 최상단={top_c[:18]!r}"
            if lat_c is not None else f"미수렴 miss={r_c_final.get('missingCount', 0) - miss_c}",
        )

        # ④-d 삭제 후 Missing 확정 → 같은 바이트로 재생성 시 Missing 해제
        saved_bytes = doc.read_bytes()
        doc.unlink()
        r_miss = runner.wait_report(lambda rep: rep.get("missing") is True, timeout=5.0) or {}
        ch_d = r_miss.get("changes", 0)
        doc.write_bytes(saved_bytes)
        stop_d = time.time()
        r_d, lat_d, poll_d = wait_converged(stop_d, ch_d, lambda rep: rep.get("missing") is False)
        time.sleep(0.45)
        r_d_final = runner.read_report() or r_d
        top_d = (r_d_final.get("top") or {}).get("text", "")
        ok_d = (
            r_miss.get("missing") is True
            and r_d_final.get("missing") is False
            and "문단 61 " in top_d
            and lat_d is not None and lat_d <= 1.0
        )
        runner.check(
            "④-d 삭제 후 같은 바이트 재생성 → Missing 해제·유지·1초 수렴",
            ok_d,
            f"app={lat_d:.2f}s(poll={poll_d:.2f}s) missing={r_d_final.get('missing')} 최상단={top_d[:18]!r}"
            if lat_d is not None else f"미수렴 sawMissing={r_miss.get('missing')} finalMissing={r_d_final.get('missing')}",
        )

        # ④ 연속 쓰기
        before = (runner.read_report() or {}).get("changes", 0)
        saw_writing = False
        end = time.time() + args.burst_seconds
        i = 0
        with open(doc, "a", encoding="utf-8") as f:
            while True:
                f.write(f"\n스트리밍 줄 {i} — 에이전트가 쓰는 중\n")
                f.flush()
                i += 1
                if time.time() >= end:
                    break
                time.sleep(0.1)
                cur = runner.read_report() or {}
                saw_writing = saw_writing or bool(cur.get("writing"))
        stop = time.time()
        final_line = f"스트리밍 줄 {i - 1} — 에이전트가 쓰는 중"
        r, latency, poll_latency = wait_converged(stop, before, lambda rep: (rep.get("tail") or "").endswith(final_line))
        time.sleep(0.45)  # 보정(rAF·300ms) 이후 최종 스크롤 위치 확인
        r_settled = runner.read_report() or r
        runner.check("④ 연속 쓰기 중 '작성 중' 표시", saw_writing)
        breakdown = ""
        if latency is not None:
            parts = [f"app={latency:.2f}s", f"poll={poll_latency:.2f}s"]
            if isinstance(r.get("emittedAt"), (int, float)):
                parts.append(f"rust={r['emittedAt'] - stop:.2f}s")
            if isinstance(r.get("receivedAt"), (int, float)) and isinstance(r.get("emittedAt"), (int, float)):
                parts.append(f"ipc={r['receivedAt'] - r['emittedAt']:.2f}s")
            if isinstance(r.get("renderedAt"), (int, float)) and isinstance(r.get("receivedAt"), (int, float)):
                parts.append(f"dom={r['renderedAt'] - r['receivedAt']:.2f}s")
            breakdown = " ".join(parts)
        runner.check(
            "④ 쓰기 종료 후 1초 안에 최종본 수렴",
            latency is not None and latency <= 1.0,
            breakdown if latency is not None else f"미수렴 (마지막 tail={r.get('tail')!r})",
        )
        runner.check(
            "④ 연속 쓰기 후에도 최상단 유지",
            "문단 61 " in ((r_settled.get("top") or {}).get("text", "")),
            ((r_settled.get("top") or {}).get("text", ""))[:24],
        )
        time.sleep(2.1)
        r = runner.read_report() or {}
        runner.check("④ 쓰기 종료 2초 후 '작성 중' 해제", r.get("writing") is False)

        # ⑤ 인코딩·frontmatter (전용 p02-meta 경량 보고 분기 사용)
        enc_cases = {
            "p02-cp949.md": ("# 한글 CP949 문서\r\n\r\n똠방각하 펲시콜라\r\n".encode("cp949"), "CP949", "CRLF"),
            "p02-bom-crlf.md": (b"\xef\xbb\xbf" + "# BOM 문서\r\n\r\n본문\r\n".encode(), "UTF-8", "CRLF"),
            "p02-front.md": ("---\ntitle: 설계서\nstatus: review\ntags: [api, db]\n---\n\n# 본문\n".encode(), "UTF-8", "LF"),
        }
        for name, (data, enc, eol) in enc_cases.items():
            p = ws / name
            p.write_bytes(data)
            runner.launch_doc(p)
            rep = runner.wait_report(lambda x: x.get("phase") == "p02-meta", timeout=15.0) or {}
            ti = rep.get("textInfo") or {}
            detail = f"{ti.get('encoding')} {('BOM ' if ti.get('bom') else '')}{ti.get('eol')}"
            ok = ti.get("encoding") == enc and ti.get("eol") == eol and rep.get("documentTitle", "").startswith(name)
            if name == "p02-bom-crlf.md":
                ok = ok and ti.get("bom") is True
            if name == "p02-front.md":
                ok = ok and rep.get("frontmatterTable") == ["title", "status", "tags"]
                detail += f" fm={rep.get('frontmatterTable')}"
            runner.check(f"⑤ {name} 표시", ok, detail)

    runner.finish()


if __name__ == "__main__":
    main()
