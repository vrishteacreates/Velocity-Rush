"""Generate ``assets/velocity-rush.ico`` (Windows icon for the packaged app).

Run from the project root::

    python scripts/make_icon.py

Uses Pillow only. Draws at 1024px and downsamples so small sizes stay crisp.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "velocity-rush.ico"
PREVIEW = ROOT / "assets" / "velocity-rush-256.png"
S = 1024  # supersampled canvas


def _font(size: int) -> ImageFont.FreeTypeFont:
    fonts_dir = Path(r"C:\Windows\Fonts")
    for name in ("ariblk.ttf", "seguibl.ttf", "arialbi.ttf", "impact.ttf"):
        candidate = fonts_dir / name
        if candidate.exists():
            return ImageFont.truetype(str(candidate), size)
    return ImageFont.load_default(size)


def _vertical_gradient(size: tuple[int, int], top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    w, h = size
    grad = Image.new("RGB", (1, h))
    for y in range(h):
        t = y / max(1, h - 1)
        grad.putpixel((0, y), tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)))
    return grad.resize((w, h))


def _rounded_mask(size: tuple[int, int], radius: int, inset: int) -> Image.Image:
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((inset, inset, size[0] - inset - 1, size[1] - inset - 1), radius=radius, fill=255)
    return mask


def build() -> Image.Image:
    inset, radius = 54, 226
    mask = _rounded_mask((S, S), radius, inset)

    # --- base plate: deep navy vertical gradient ---------------------------
    plate = _vertical_gradient((S, S), (26, 38, 92), (5, 7, 15))
    # soft violet / cyan corner glows
    glow = Image.new("RGB", (S, S), (0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-220, -260, 620, 520), fill=(24, 120, 190))
    gd.ellipse((520, 520, 1260, 1240), fill=(120, 56, 190))
    gd.ellipse((420, -260, 1180, 420), fill=(190, 84, 18))
    glow = glow.filter(ImageFilter.GaussianBlur(150))
    plate = Image.blend(plate, glow, 0.42)

    # diagonal speed streaks behind the mark
    streak = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(streak)
    for i, (y, w, a) in enumerate([(250, 420, 70), (345, 260, 46), (690, 520, 58), (790, 300, 40)]):
        color = (24, 216, 255, a) if i % 2 == 0 else (255, 122, 26, a)
        sd.rounded_rectangle((-120 + i * 30, y, w, y + 26), radius=13, fill=color)
    streak = streak.filter(ImageFilter.GaussianBlur(2))
    plate = Image.alpha_composite(plate.convert("RGBA"), Image.composite(streak, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask)).convert("RGB")

    # --- italic "V" mark ---------------------------------------------------
    letter = Image.new("L", (S, S), 0)
    ld = ImageDraw.Draw(letter)
    font = _font(660)
    bbox = ld.textbbox((0, 0), "V", font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    x = (S - tw) // 2 - bbox[0] - 26
    y = (S - th) // 2 - bbox[1] - 8
    ld.text((x, y), "V", font=font, fill=255)
    # shear for an italic, forward-leaning look
    shear = 0.16
    letter = letter.transform((S, S), Image.AFFINE, (1, shear, -shear * S * 0.62, 0, 1, 0), resample=Image.BICUBIC)

    # neon under-glow for the letter
    halo = letter.filter(ImageFilter.MaxFilter(31)).filter(ImageFilter.GaussianBlur(34))
    halo_layer = Image.new("RGBA", (S, S), (24, 216, 255, 0))
    halo_layer.putalpha(halo.point(lambda v: min(255, int(v * 1.5))))
    plate = Image.alpha_composite(plate.convert("RGBA"), Image.composite(halo_layer, Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask))

    # letter fill: white at the top easing into ice cyan
    fill = _vertical_gradient((S, S), (255, 255, 255), (112, 232, 255)).convert("RGBA")
    fill.putalpha(letter)
    # subtle inner shade at the bottom edge of the letter
    plate = Image.alpha_composite(plate, fill)

    # orange speed tick + checkered strip at the bottom
    accent = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ad = ImageDraw.Draw(accent)
    ad.rounded_rectangle((642, 700, 906, 760), radius=30, fill=(255, 122, 26, 255))
    ad.rounded_rectangle((716, 612, 906, 660), radius=24, fill=(255, 122, 26, 235))
    cell = 46
    for row in range(2):
        for col in range(6):
            if (row + col) % 2 == 0:
                x0 = 640 + col * cell
                y0 = 800 + row * cell
                ad.rectangle((x0, y0, x0 + cell, y0 + cell), fill=(232, 240, 255, 235))
    accent = accent.filter(ImageFilter.GaussianBlur(0.8))
    plate = Image.alpha_composite(plate, accent)

    # --- neon rim ----------------------------------------------------------
    rim_mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(rim_mask).rounded_rectangle((inset, inset, S - inset - 1, S - inset - 1), radius=radius, outline=255, width=16)
    rim_glow = rim_mask.filter(ImageFilter.GaussianBlur(26))
    rim_glow_layer = Image.new("RGBA", (S, S), (60, 200, 255, 0))
    rim_glow_layer.putalpha(rim_glow.point(lambda v: int(v * 0.9)))
    plate = Image.alpha_composite(plate, rim_glow_layer)
    rim = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    rim_grad = Image.linear_gradient("L").resize((S, S)).rotate(-35, resample=Image.BICUBIC, expand=False)
    neon = Image.merge("RGBA", (
        Image.linear_gradient("L").resize((S, S)),  # R ramp (top -> bottom)
        Image.linear_gradient("L").rotate(90).resize((S, S)),  # G ramp (left -> right)
        Image.new("L", (S, S), 255),
        rim_mask,
    ))
    rim.paste(neon, (0, 0), rim_mask)
    plate = Image.alpha_composite(plate, rim)

    # clip everything to the rounded-square silhouette
    out = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    out.paste(plate.convert("RGB"), (0, 0), mask)
    return out


def main() -> None:
    icon = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    icon.resize((256, 256), Image.LANCZOS).save(PREVIEW)
    icon.save(
        OUT,
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
    )
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)")
    print(f"wrote {PREVIEW.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
