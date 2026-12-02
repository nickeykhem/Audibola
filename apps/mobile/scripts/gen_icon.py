#!/usr/bin/env python3
"""Audibola launcher icon v2 — per vision QA:
centered play badge on dark knockout plate, headphone cups at 3/9 o'clock,
one ripple only, cream rim family, nothing outside adaptive safe zone."""
import math, os
from PIL import Image, ImageDraw, ImageFilter

S = 4320
def C(x): return x * S / 1080.0

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

VIOLET = (139, 92, 246)
FUCHSIA = (236, 72, 153)
AMBER = (245, 158, 11)
CREAM = (254, 243, 199)
DARK = (21, 16, 28)

def main():
    img = Image.new("RGBA", (int(S), int(S)), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = C(540)
    r = C(228)


    # headphone band: top half-circle, ends at 3/9 o'clock
    br = r + C(56)
    d.arc([cx - br, cy - br, cx + br, cy + br], start=180, end=360,
          fill=VIOLET + (255,), width=int(C(36)))

    # orb gradient (fuchsia top -> violet mid -> amber bottom)
    orb = Image.new("RGBA", (int(S), int(S)), (0, 0, 0, 0))
    od = ImageDraw.Draw(orb)
    top, bot = cy - r, cy + r
    steps = 260
    for k in range(steps):
        t0 = k / steps
        y0 = top + (bot - top) * t0
        y1 = top + (bot - top) * ((k + 1) / steps)
        col = lerp(lerp(FUCHSIA, VIOLET, min(1, t0 * 1.7)), AMBER, max(0.0, (t0 - .5) / .5) ** 1.1)
        dx = math.sqrt(max(0.0, 1 - ((t0 * 2) - 1) ** 2))
        od.rectangle([cx - r * dx, y0, cx + r * dx, y1 + 1], fill=col + (255,))
    mask = Image.new("L", (int(S), int(S)), 0)
    ImageDraw.Draw(mask).ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
    img.paste(orb, (0, 0), mask)

    # sheen
    sheen = Image.new("RGBA", (int(S), int(S)), (0, 0, 0, 0))
    ImageDraw.Draw(sheen).ellipse([cx - r * .75, cy - r * .8, cx + r * .3, cy - r * .1], fill=(255, 255, 255, 60))
    sheen = sheen.filter(ImageFilter.GaussianBlur(C(44)))
    smask = Image.composite(mask, Image.new("L", sheen.size, 0), sheen.split()[3])
    img.paste(sheen, (0, 0), smask)

    d2 = ImageDraw.Draw(img)
    # equalizer bars (dark), kept clear of the badge radius
    bars = [0.30, 0.62, 0.92, 1.0, 0.78, 0.46]
    bw, gap = C(30), C(20)
    total = len(bars) * bw + (len(bars) - 1) * gap
    x = cx - total / 2
    for h in bars:
        hh = r * 0.66 * h
        d2.rounded_rectangle([x, cy - hh, x + bw, cy + hh], radius=C(15), fill=DARK + (205,))
        x += bw + gap

    # central badge: dark plate + cream ring + cream/amber play triangle
    pr = C(96)
    d2.ellipse([cx - pr, cy - pr, cx + pr, cy + pr], fill=DARK + (255,), outline=CREAM + (255,), width=int(C(13)))
    ps = C(46)
    d2.polygon([(cx - ps * .55, cy - ps), (cx - ps * .55, cy + ps), (cx + ps * .95, cy)], fill=CREAM + (255,))

    # cream rim on orb
    d2.ellipse([cx - r, cy - r, cx + r, cy + r], outline=CREAM + (90,), width=int(C(9)))

    # ear cups at 3 and 9 o'clock, clamping the orb sides
    for sgn in (-1, 1):
        ex = cx + sgn * br
        ey = cy
        w2, h2 = C(44), C(72)
        d2.rounded_rectangle([ex - w2, ey - h2, ex + w2, ey + h2], radius=C(34),
                             fill=lerp(VIOLET, FUCHSIA, .35) + (255,),
                             outline=CREAM + (230,), width=int(C(11)))
    return img

root = "/Users/nickey/audiobook-lab/BusTAudioBooks-App/android/app/src/main/res"
base = main()

def save(img, size, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.resize((size, size), Image.LANCZOS).save(path, "PNG")

def fullbleed(round_=False):
    im = Image.new("RGBA", (int(S), int(S)), DARK + (255,))
    im.alpha_composite(base)
    if round_:
        m = Image.new("L", (int(S), int(S)), 0)
        ImageDraw.Draw(m).ellipse([0, 0, S - 1, S - 1], fill=255)
        out = Image.new("RGBA", (int(S), int(S)), (0, 0, 0, 0))
        out.paste(im, (0, 0), m)
        im = out
    return im

for d, leg, fg in [("mdpi", 48, 108), ("hdpi", 72, 162), ("xhdpi", 96, 216),
                   ("xxhdpi", 144, 324), ("xxxhdpi", 192, 432)]:
    save(fullbleed(), leg, f"{root}/mipmap-{d}/ic_launcher.webp")
    save(fullbleed(True), leg, f"{root}/mipmap-{d}/ic_launcher_round.webp")
    fgim = Image.new("RGBA", (int(S), int(S)), (0, 0, 0, 0))
    art = base.resize((int(S * 0.60), int(S * 0.60)), Image.LANCZOS)
    fgim.paste(art, (int((S - art.width) / 2), int((S - art.height) / 2)), art)
    save(fgim, fg, f"{root}/mipmap-{d}/ic_launcher_foreground.webp")

for d, sz in [("mdpi", 288), ("hdpi", 432), ("xhdpi", 576), ("xxhdpi", 864), ("xxxhdpi", 1152)]:
    art = base.resize((int(S * 0.92), int(S * 0.92)), Image.LANCZOS)
    sp = Image.new("RGBA", (int(S), int(S)), (0, 0, 0, 0))
    sp.paste(art, (int((S - art.width) / 2), int((S - art.height) / 2)), art)
    save(sp, sz, f"{root}/drawable-{d}/splashscreen_logo.png")

# adaptive foreground must survive circle+square masks: render mock crops
mock = Image.new("RGBA", (int(S), int(S)), DARK + (255,))
mock.alpha_composite(fgim)  # 1080-canvas foreground already scaled
for shape, name in [("circle", "crop_circle.png"), ("square", "crop_square.png")]:
    m = mock.crop((int(S * .19), int(S * .19), int(S * .81), int(S * .81))) if shape == "circle" else mock.resize((int(S * .62), int(S * .62)))
    out = Image.new("RGBA", (512, 512), (0, 0, 0, 0))
    if shape == "circle":
        mm = Image.new("L", m.size, 0)
        ImageDraw.Draw(mm).ellipse([0, 0, m.size[0] - 1, m.size[1] - 1], fill=255)
        out.paste(m.resize((512, 512)), (0, 0), mm.resize((512, 512)))
    else:
        out.paste(m.resize((512, 512)), (0, 0))
    out.save(f"/Users/nickey/.hermes/cache/scratch/audibola_{name}")

save(fullbleed(), 512, "/Users/nickey/.hermes/cache/scratch/audibola_icon_512.png")
print("v2 icons written")
