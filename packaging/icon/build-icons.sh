#!/bin/sh
# icon-1024.png에서 PNG와 ICNS를 만들고 분리한 캐릭터로 Windows용 ICO를 만든다.
#
# 원본 icon-1024.png는 character/의 스크립트로 만든다(§9.1).
# 필요 도구: macOS 기본 도구(sips, iconutil) + python3(Pillow)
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
mkdir "$WORK/icon.iconset"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$WORK/icon-1024.png" --out "$WORK/icon.iconset/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$WORK/icon-1024.png" --out "$WORK/icon.iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$WORK/icon.iconset" -o "$WORK/icon.icns"

python3 -I build-windows-icon.py

# 2) 모든 단계가 성공한 뒤에만 결과물 교체
cp "$WORK/icon.iconset/icon_256x256.png" icon-256.png
cp "$WORK/icon.icns" icon.icns
echo "done: icon-256.png icon.icns icon.ico"
