# character.png를 차콜("Soft Dark") 배경 판에 얹어 ../icon-1024.png(아이콘 원본)를 만든다.
# 실행: uv run --with pillow --with numpy python -I compose-icon.py
# 판 위치·모서리 반지름은 이전 SVG 아이콘과 같다(1024 캔버스, 100~924, 반지름 186).
import pathlib
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

here = pathlib.Path(__file__).parent
W, BOX, RX = 1024, (100, 100, 924, 924), 186
TOP, BOTTOM = (35, 36, 58), (13, 14, 26)

t = np.linspace(0, 1, W)[:, None, None]
grad = np.array(TOP) * (1 - t) + np.array(BOTTOM) * t
plate = Image.fromarray(np.broadcast_to(grad, (W, W, 3)).astype(np.uint8)).convert("RGBA")

character = Image.open(here / "character.png").convert("RGBA")
layer = Image.new("RGBA", (W, W), (0, 0, 0, 0))
layer.paste(character, (100, 100), character)

# 캐릭터 아래 은은한 그림자(아래로 22px)
shadow = Image.new("RGBA", (W, W), (20, 10, 60, 0))
shadow.putalpha(layer.getchannel("A").filter(ImageFilter.GaussianBlur(24)).point(lambda v: int(v * 0.35)))
shadow = shadow.transform((W, W), Image.AFFINE, (1, 0, 0, 0, 1, -22))

# 판 가장자리의 얇은 밝은 테두리
rim = Image.new("RGBA", (W, W), (0, 0, 0, 0))
ImageDraw.Draw(rim).rounded_rectangle((102, 102, 922, 922), RX - 2, outline=(255, 255, 255, 40), width=4)

plate.alpha_composite(shadow)
plate.alpha_composite(layer)
plate.alpha_composite(rim)

mask = Image.new("L", (W, W), 0)
ImageDraw.Draw(mask).rounded_rectangle(BOX, RX, fill=255)
out = Image.new("RGBA", (W, W), (0, 0, 0, 0))
out.paste(plate, (0, 0), mask)
out.save(here.parent / "icon-1024.png")
