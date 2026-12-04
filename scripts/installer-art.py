"""Draws the pictures of the Windows installer (scripts/installer.nsi), in the app's colours.

    python3 scripts/installer-art.py      (needs Pillow)

Writes build/windows/installer-side.bmp (welcome and finish pages) and
build/windows/installer-header.bmp (the other pages), at twice the size NSIS shows
them, so they stay sharp on high-DPI screens.
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "build" / "windows"
ICON = Image.open(ROOT / "build" / "appicon.png").convert("RGBA")

BG = (15, 16, 18)
LINE = (36, 39, 45)
ACCENT = (230, 180, 80)
FG = (212, 215, 221)
MUTED = (124, 131, 142)
S = 2  # scale


def glow(size, center, radius, color, alpha):
    layer = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x, y = center
    d.ellipse((x - radius, y - radius, x + radius, y + radius), fill=color + (alpha,))
    return layer.filter(ImageFilter.GaussianBlur(radius * 0.6))


def side():
    w, h = 164 * S, 314 * S
    img = Image.new("RGBA", (w, h), BG + (255,))
    img.alpha_composite(glow((w, h), (w // 2, 120 * S), 70 * S, ACCENT, 60))
    d = ImageDraw.Draw(img)
    # a faint grid, like a terminal
    for y in range(0, h, 12 * S):
        d.line((0, y, w, y), fill=(19, 21, 24), width=1)
    icon = ICON.resize((84 * S, 84 * S), Image.LANCZOS)
    img.alpha_composite(icon, ((w - icon.width) // 2, 78 * S))
    # a few lines of "output" under the icon
    y = 196 * S
    for width, color in ((92, ACCENT), (118, MUTED), (70, MUTED), (104, LINE)):
        x = (w - width * S) // 2
        d.rounded_rectangle((x, y, x + width * S, y + 5 * S), radius=3 * S, fill=color)
        y += 13 * S
    d.rectangle((w - 2 * S, 0, w, h), fill=LINE)
    return img.convert("RGB")


def header():
    w, h = 150 * S, 57 * S
    img = Image.new("RGBA", (w, h), BG + (255,))
    img.alpha_composite(glow((w, h), (w - 30 * S, h // 2), 34 * S, ACCENT, 50))
    icon = ICON.resize((40 * S, 40 * S), Image.LANCZOS)
    img.alpha_composite(icon, (w - icon.width - 10 * S, (h - icon.height) // 2))
    return img.convert("RGB")


OUT.mkdir(parents=True, exist_ok=True)
side().save(OUT / "installer-side.bmp")
header().save(OUT / "installer-header.bmp")
print("wrote", OUT / "installer-side.bmp", "and", OUT / "installer-header.bmp")
