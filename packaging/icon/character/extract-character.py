# ChatGPT로 만든 원본(original-chatgpt.png)에서 날다람쥐 캐릭터만 분리해 character.png(824×824, 투명 배경)로 저장한다.
# 실행: uv run --with opencv-python-headless --with numpy python -I extract-character.py
# 날개막 그늘이 원본 배경과 색이 비슷해 색만으로는 분리되지 않으므로 GrabCut으로 경계를 잡는다.
import pathlib
import cv2
import numpy as np

here = pathlib.Path(__file__).parent
img = cv2.imread(str(here / "original-chatgpt.png"))
hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
sat = hsv[..., 1] / 255.0
val = hsv[..., 2] / 255.0

# 저채도는 캐릭터, 고채도와 검은 테두리는 배경으로 초기화
mask = np.full(sat.shape, cv2.GC_PR_BGD, np.uint8)
mask[sat < 0.47] = cv2.GC_PR_FGD
mask[sat < 0.25] = cv2.GC_FGD
mask[sat > 0.62] = cv2.GC_BGD
mask[val < 0.2] = cv2.GC_BGD
bgd = np.zeros((1, 65), np.float64)
fgd = np.zeros((1, 65), np.float64)
cv2.grabCut(img, mask, None, bgd, fgd, 8, cv2.GC_INIT_WITH_MASK)
fg = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)

# 가장 큰 덩어리만 남기고 눈·입 같은 안쪽 구멍을 채운다
_, labels, stats, _ = cv2.connectedComponentsWithStats(fg)
largest = 1 + np.argmax(stats[1:, cv2.CC_STAT_AREA])
fg = np.where(labels == largest, 255, 0).astype(np.uint8)
contours, _ = cv2.findContours(fg, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
alpha = np.zeros_like(fg)
cv2.drawContours(alpha, contours, -1, 255, -1)
alpha = cv2.morphologyEx(alpha, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
alpha = cv2.GaussianBlur(cv2.erode(alpha, np.ones((3, 3), np.uint8)), (0, 0), 1.2)

rgba = cv2.cvtColor(img, cv2.COLOR_BGR2BGRA)
rgba[..., 3] = alpha
# 원본의 둥근 사각형 안쪽(1080px)을 아이콘 판 크기(824px)로 줄인다
inner = rgba[88:1168, 82:1162]
cv2.imwrite(str(here / "character.png"), cv2.resize(inner, (824, 824), interpolation=cv2.INTER_AREA))
