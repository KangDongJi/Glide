"""흰 배경/검은 배경으로 각각 렌더링한 PNG 두 장에서 투명도(alpha)를 복원한다.

qlmanage는 SVG를 항상 불투명 배경 위에 그리므로, 같은 그림을 흰색·검은색 위에 그린 뒤
  alpha = 1 - (white - black) / 255,  color = black / alpha
로 원래의 RGBA를 계산한다. 외부 패키지 없이 표준 라이브러리만 사용한다.

사용법: python3 -I alpha_from_pair.py <on_white.png> <on_black.png> <out.png>
"""
import struct
import sys
import zlib


def read_png(path):
    data = open(path, "rb").read()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        raise SystemExit(f"PNG가 아님: {path}")
    i, idat = 8, b""
    while i < len(data):
        n, typ = struct.unpack(">I4s", data[i:i + 8])
        chunk = data[i + 8:i + 8 + n]
        if typ == b"IHDR":
            w, h, depth, ctype = struct.unpack(">IIBB", chunk[:10])
            if depth != 8 or ctype not in (2, 6):
                raise SystemExit(f"지원하지 않는 PNG 형식: depth={depth} type={ctype}")
        elif typ == b"IDAT":
            idat += chunk
        i += 12 + n
    bpp = 4 if ctype == 6 else 3
    stride = w * bpp
    raw = zlib.decompress(idat)
    out = bytearray(w * h * bpp)
    prev = bytearray(stride)
    for y in range(h):
        f = raw[y * (stride + 1)]
        line = bytearray(raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)])
        if f == 1:
            for x in range(bpp, stride):
                line[x] = (line[x] + line[x - bpp]) & 255
        elif f == 2:
            for x in range(stride):
                line[x] = (line[x] + prev[x]) & 255
        elif f == 3:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                line[x] = (line[x] + (a + prev[x]) // 2) & 255
        elif f == 4:
            for x in range(stride):
                a = line[x - bpp] if x >= bpp else 0
                b = prev[x]
                c = prev[x - bpp] if x >= bpp else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return w, h, bpp, out


def write_png(path, w, h, rgba):
    rows = b"".join(b"\x00" + bytes(rgba[y * w * 4:(y + 1) * w * 4]) for y in range(h))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)

    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(rows, 9))
           + chunk(b"IEND", b""))
    open(path, "wb").write(png)


def main():
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    w1, h1, b1, white = read_png(sys.argv[1])
    w2, h2, b2, black = read_png(sys.argv[2])
    if (w1, h1) != (w2, h2):
        raise SystemExit("두 이미지 크기가 다름")
    out = bytearray(w1 * h1 * 4)
    for i in range(w1 * h1):
        wr, wg, wb = white[i * b1:i * b1 + 3]
        kr, kg, kb = black[i * b2:i * b2 + 3]
        # 채널별 차이의 평균으로 alpha 추정 (안티앨리어싱 오차 완화)
        diff = ((wr - kr) + (wg - kg) + (wb - kb)) / 3
        a = max(0.0, min(255.0, 255 - diff))
        o = i * 4
        if a <= 0.5:
            out[o:o + 4] = b"\x00\x00\x00\x00"
            continue
        scale = 255 / a
        out[o] = min(255, round(kr * scale))
        out[o + 1] = min(255, round(kg * scale))
        out[o + 2] = min(255, round(kb * scale))
        out[o + 3] = round(a)
    write_png(sys.argv[3], w1, h1, out)


if __name__ == "__main__":
    main()
