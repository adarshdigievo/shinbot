"""Draw the app, tray and badge icons from the brand images. Needs Pillow.

uv run --no-project --with pillow==12.3.0 python desktop/scripts/make_icons.py
"""

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageOps

DESKTOP = Path(__file__).resolve().parents[1]
BRAND = DESKTOP.parent / "src/shinbot/web/brand"
BUILD, ASSETS = DESKTOP / "build", DESKTOP / "assets"


def rounded(image, radius):
    """Give a square image smooth round corners, drawn at four times the size."""
    size = image.width * 4
    mask = Image.new("L", (size, size))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius * size, fill=255)
    image = image.convert("RGBA")
    image.putalpha(mask.resize(image.size, Image.LANCZOS))
    return image


def main():
    (BUILD / "icons").mkdir(parents=True, exist_ok=True)
    ASSETS.mkdir(exist_ok=True)
    # The mascot on its light plate stays readable on dark and light taskbars.
    plate = Image.open(BRAND / "mascot-light.png").convert("RGB").crop((177, 175, 1077, 1075))
    app = rounded(plate.resize((1024, 1024), Image.LANCZOS), 0.22)

    app.resize((256, 256), Image.LANCZOS).save(
        BUILD / "icon.ico", sizes=[(n, n) for n in (16, 20, 24, 32, 40, 48, 64, 128, 256)]
    )
    for size in (16, 32, 48, 64, 128, 256, 512):
        app.resize((size, size), Image.LANCZOS).save(BUILD / f"icons/{size}x{size}.png", optimize=True)
    # macOS leaves a margin around the plate.
    mac = Image.new("RGBA", (1024, 1024))
    mac.alpha_composite(app.resize((824, 824), Image.LANCZOS), (100, 100))
    mac.save(BUILD / "icon.icns")

    app.resize((256, 256), Image.LANCZOS).save(ASSETS / "icon.png", optimize=True)
    for scale, suffix in ((1, ""), (2, "@2x")):
        app.resize((16 * scale, 16 * scale), Image.LANCZOS).save(ASSETS / f"tray{suffix}.png")

    # The macOS menu bar wants one colour with transparency: the outline of the mascot, eyes cut out.
    mascot = Image.open(BRAND / "shinbot-icon.png")
    dark = ImageOps.invert(mascot.convert("L")).point(lambda value: 255 if value > 60 else value * 4)
    shape = ImageChops.multiply(mascot.getchannel("A"), dark)
    edges = mascot.getchannel("A").point(lambda value: 255 if value > 24 else 0).getbbox()
    shape = shape.crop(edges)
    for scale, suffix in ((1, ""), (2, "@2x")):
        size = 18 * scale
        fitted = ImageOps.contain(shape, (size, size), Image.LANCZOS)
        icon = Image.new("RGBA", (size, size))
        icon.putalpha(ImageOps.pad(fitted, (size, size), Image.LANCZOS))
        icon.save(ASSETS / f"trayTemplate{suffix}.png")

    badge = Image.new("RGBA", (128, 128))
    ImageDraw.Draw(badge).ellipse((8, 8, 119, 119), fill="#0b7bff", outline="white", width=10)
    badge.resize((32, 32), Image.LANCZOS).save(ASSETS / "badge.png")

    mascot.crop(edges).save(ASSETS / "mascot.png", optimize=True)


if __name__ == "__main__":
    main()
