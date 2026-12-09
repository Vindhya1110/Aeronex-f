"""Draw the Aeronex app icons (PNG) for the installable web app and the mobile wrapper: python tools/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "site" / "icons"


def icon(size: int, maskable: bool = False) -> Image.Image:
    s = size * 4                                              # draw large, then downsample for smooth edges
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # background: dark teal; maskable icons are full-bleed (the OS crops them), others are a rounded square
    for y in range(s):
        t = y / s
        d.line([(0, y), (s, y)], fill=(int(4 + 6 * t), int(20 + 36 * t), int(28 + 40 * t), 255))
    if not maskable:
        mask = Image.new("L", (s, s), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, s - 1, s - 1], radius=int(s * 0.22), fill=255)
        img.putalpha(mask)
        d = ImageDraw.Draw(img)
    k = 0.58 if maskable else 0.7                             # maskable: keep the mark inside the safe zone
    c, r, w = s / 2, s * k / 2, int(s * 0.045)
    d.ellipse([c - r, c - r, c + r, c + r], outline=(94, 234, 212, 255), width=w)
    pts = []
    import math
    for i in range(0, 101):
        x = c - r * 0.78 + (r * 1.56) * i / 100
        y = c + math.sin(i / 100 * 2 * math.pi * 1.5) * r * 0.22
        pts.append((x, y))
    d.line(pts, fill=(56, 189, 248, 255), width=w, joint="curve")
    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for name, size, mk in (("icon-192.png", 192, False), ("icon-512.png", 512, False), ("maskable-512.png", 512, True), ("apple-touch-icon.png", 180, False)):
        icon(size, mk).save(OUT / name)
        print("wrote", OUT / name)
