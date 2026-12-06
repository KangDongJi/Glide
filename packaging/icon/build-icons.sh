#!/bin/sh
# icon-1024.png(원본) → icon-256.png(런타임 창 아이콘), icon.icns(macOS), icon.ico(Windows)
#
# 원본 icon-1024.png는 character/의 스크립트로 만든다(§9.1). 이 스크립트는 원본을 크기별로 줄이기만 한다.
# 필요 도구: macOS 기본 도구(sips, iconutil) + python3(표준 라이브러리만 사용)
# 배포 빌드는 저장소에 커밋된 산출물을 그대로 쓰고, 이 스크립트는 아이콘을 바꿀 때만 실행한다.
set -eu
cd "$(dirname "$0")"

for tool in sips iconutil python3; do
  command -v "$tool" >/dev/null 2>&1 || { echo "필요한 도구 없음: $tool" >&2; exit 1; }
done
[ -s icon-1024.png ] || { echo "원본 없음: icon-1024.png" >&2; exit 1; }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/md-viewer-icon.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cp icon-1024.png "$WORK/icon-1024.png"

# 1) 크기별 산출물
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

# 2) 모든 단계가 성공한 뒤에만 결과물 교체
cp "$WORK/ico/256.png" icon-256.png
cp "$WORK/icon.icns" icon.icns
cp "$WORK/icon.ico" icon.ico
echo "done: icon-256.png icon.icns icon.ico"
