#!/bin/sh
# icon.svg → icon-1024.png, icon-256.png(런타임 창 아이콘), icon.icns(macOS), icon.ico(Windows)
#
# 필요 도구: macOS 기본 도구(qlmanage, sips, iconutil) + python3(표준 라이브러리만 사용)
# 배포 빌드는 저장소에 커밋된 산출물을 그대로 쓰고, 이 스크립트는 아이콘을 바꿀 때만 실행한다.
set -eu
cd "$(dirname "$0")"

for tool in qlmanage sips iconutil python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "필요한 도구 없음: $tool" >&2; exit 1; }
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/md-viewer-icon.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# 1) 흰 배경 / 검은 배경 렌더링 (qlmanage는 투명 배경을 보존하지 않음)
cp icon.svg "$WORK/on_white.svg"
sed 's#<defs>#<rect width="1024" height="1024" fill="\#000"/><defs>#' icon.svg > "$WORK/on_black.svg"
grep -q 'fill="#000"' "$WORK/on_black.svg" || { echo "검은 배경 SVG 생성 실패" >&2; exit 1; }

qlmanage -t -s 1024 -o "$WORK" "$WORK/on_white.svg" >/dev/null 2>&1
qlmanage -t -s 1024 -o "$WORK" "$WORK/on_black.svg" >/dev/null 2>&1
[ -s "$WORK/on_white.svg.png" ] || { echo "렌더링 실패(흰 배경)" >&2; exit 1; }
[ -s "$WORK/on_black.svg.png" ] || { echo "렌더링 실패(검은 배경)" >&2; exit 1; }

# 2) 두 렌더링의 차이로 alpha 복원
python3 -I alpha_from_pair.py "$WORK/on_white.svg.png" "$WORK/on_black.svg.png" "$WORK/icon-1024.png"

# 3) 크기별 산출물
mkdir "$WORK/icon.iconset" "$WORK/ico"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$WORK/icon-1024.png" --out "$WORK/icon.iconset/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$WORK/icon-1024.png" --out "$WORK/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/icon.iconset" -o "$WORK/icon.icns"

for s in 16 24 32 48 64 128 256; do
  sips -z "$s" "$s" "$WORK/icon-1024.png" --out "$WORK/ico/$s.png" >/dev/null
done
python3 -I - "$WORK/ico" "$WORK/icon.ico" <<'PY'
import struct, sys
src, dst = sys.argv[1], sys.argv[2]
sizes = [16, 24, 32, 48, 64, 128, 256]
datas = [open(f"{src}/{s}.png", "rb").read() for s in sizes]
off = 6 + 16 * len(sizes)
ents = b""
for s, d in zip(sizes, datas):
    ents += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(d), off)
    off += len(d)
open(dst, "wb").write(struct.pack("<HHH", 0, 1, len(sizes)) + ents + b"".join(datas))
PY

# 4) 모든 단계가 성공한 뒤에만 결과물 교체
cp "$WORK/icon-1024.png" icon-1024.png
cp "$WORK/ico/256.png" icon-256.png
cp "$WORK/icon.icns" icon.icns
cp "$WORK/icon.ico" icon.ico
echo "done: icon-1024.png icon-256.png icon.icns icon.ico"
