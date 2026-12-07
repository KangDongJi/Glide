# 분리한 캐릭터를 투명 배경에 배치해 Windows용 아이콘을 만든다.
from io import BytesIO
from pathlib import Path

from PIL import Image


def main():
    icon_dir = Path(__file__).resolve().parent
    tauri_icons = icon_dir.parent.parent / "src-tauri" / "icons"
    sizes = [(size, size) for size in (16, 24, 32, 48, 64, 128, 256)]
    padding = 12

    with Image.open(icon_dir / "character" / "character.png") as source:
        character = source.convert("RGBA")
    character = character.crop(character.getchannel("A").getbbox())
    side = max(character.size) + 2 * padding
    artwork = Image.new("RGBA", (side, side))
    artwork.alpha_composite(character, ((side - character.width) // 2, (side - character.height) // 2))

    output = BytesIO()
    artwork.save(output, format="ICO", sizes=sizes)
    icon_data = output.getvalue()
    (icon_dir / "icon.ico").write_bytes(icon_data)
    (tauri_icons / "icon.ico").write_bytes(icon_data)


if __name__ == "__main__":
    main()
