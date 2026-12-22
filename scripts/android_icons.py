"""Make the phone app's launcher icons from assets/brand/galpi-icon.svg.

Android 8 and later draw an adaptive icon: a background layer and a foreground layer on a 108dp
canvas, of which the launcher shows only the middle (a circle, a squircle or a rounded square,
72dp across) and promises to keep a circle 66dp across. So the foreground is the G alone, sized to
sit inside that circle, over a plain green background. Android 13's themed icons take the same G as
the monochrome layer. Older launchers get the whole tile (ic_launcher) and a round version.

Needs rsvg-convert and Pillow. Run from the repository root:  python3 scripts/android_icons.py
"""
from __future__ import annotations

import math
import re
import subprocess
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SVG = ROOT / "assets/brand/galpi-icon.svg"
RES = ROOT / "mobile/src-tauri/gen/android/app/src/main/res"
DENSITIES = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
GREEN = "#1E5A46"
# the G's farthest point from the middle, in dp of the 108dp canvas (the launcher keeps 33dp)
G_RADIUS_DP = 27
# on the old round icon, as a share of the icon's width
ROUND_G_RADIUS = 0.37


def render(svg: str, size: int) -> Image.Image:
    with tempfile.TemporaryDirectory() as d:
        src, out = Path(d) / "in.svg", Path(d) / "out.png"
        src.write_text(svg)
        subprocess.run(["rsvg-convert", "-w", str(size), "-h", str(size), "-o", str(out), str(src)], check=True)
        return Image.open(out).convert("RGBA")


def g_alone(svg: str) -> str:
    """The brand icon without its green tile: the G on nothing."""
    return re.sub(r"<rect[^>]*/>", "", svg, count=1)


def place(g: Image.Image, size: int, radius: float) -> Image.Image:
    """The G, scaled so its farthest point is `radius` px from the middle of a `size` canvas."""
    box = g.getbbox()
    assert box
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    a = g.getchannel("A").load()
    far = max(
        math.hypot(x - cx, y - cy)
        for y in range(box[1], box[3], 2)
        for x in range(box[0], box[2], 2)
        if a[x, y] > 40
    )
    k = radius / far
    small = g.resize((round(g.width * k), round(g.height * k)), Image.LANCZOS)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.alpha_composite(small, (round(size / 2 - cx * k), round(size / 2 - cy * k)))
    return out


def main() -> None:
    svg = SVG.read_text()
    g = render(g_alone(svg), 2048)
    for name, dens in DENSITIES.items():
        folder = RES / f"mipmap-{name}"
        canvas = round(108 * dens)
        fg = place(g, canvas, G_RADIUS_DP * dens)
        fg.save(folder / "ic_launcher_foreground.png")
        fg.save(folder / "ic_launcher_monochrome.png")

        legacy = round(48 * dens)
        render(svg, legacy).save(folder / "ic_launcher.png")

        big = legacy * 4  # drawn large and shrunk, for a smooth edge
        disc = Image.new("RGBA", (big, big), (0, 0, 0, 0))
        ImageDraw.Draw(disc).ellipse((0, 0, big - 1, big - 1), fill=GREEN)
        disc.alpha_composite(place(g, big, ROUND_G_RADIUS * big))
        disc.resize((legacy, legacy), Image.LANCZOS).save(folder / "ic_launcher_round.png")

    (RES / "values/ic_launcher_background.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n'
        f'  <color name="ic_launcher_background">{GREEN}</color>\n</resources>\n'
    )
    (RES / "mipmap-anydpi-v26/ic_launcher.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '  <background android:drawable="@color/ic_launcher_background"/>\n'
        '  <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n'
        '  <monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>\n'
        "</adaptive-icon>\n"
    )
    print("made launcher icons in", RES)


if __name__ == "__main__":
    main()
