#!/usr/bin/env python3
"""Draws the share card (web/public/share/blockula.png, 1200x630): the art X, iMessage and Slack
show when a Blockula link is shared. Same palette and faces as the site and the node's explorer.
Needs Pillow and the fonts' .ttf files (IM Fell English, UnifrakturMaguntia), in $FONTS or ~/.fonts.

    FONTS=~/.fonts python3 scripts/share-image/make.py
"""
import os
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
OUT = HERE.parent.parent / "web" / "public" / "share" / "blockula.png"
FONTS = Path(os.environ.get("FONTS", Path.home() / ".fonts"))
INK, PAPER, BLOOD = (23, 18, 15), (236, 227, 205), (141, 20, 24)
W, H, S = 1200, 630, 2  # drawn at 2x, then reduced for smooth edges

def font(name, size):
    return ImageFont.truetype(str(FONTS / name), size * S)

img = Image.new("RGB", (W * S, H * S), INK)
d = ImageDraw.Draw(img)
s = lambda *v: [x * S for x in v]

# Double frame, as on the site's header and the X banner.
d.rectangle(s(14, 14, W - 14, H - 14), outline=PAPER, width=3 * S)
d.rectangle(s(26, 26, W - 26, H - 26), outline=PAPER, width=1 * S)

# Bat on a paper disc.
cx, cy, r = 905, 315, 232
d.ellipse(s(cx - r, cy - r, cx + r, cy + r), fill=PAPER)
bat = Image.open(HERE / "bat.png").convert("RGBA")
bw = 400 * S
bat = bat.resize((bw, round(bat.height * bw / bat.width)), Image.LANCZOS)
img.paste(bat, (cx * S - bat.width // 2, cy * S - bat.height // 2 + 6 * S), bat)

# Wordmark, rule, tagline.
d.text(s(78, 118), "Blockula", font=font("UnifrakturMaguntia.ttf", 156), fill=PAPER)
d.line(s(84, 318, 640, 318), fill=BLOOD, width=3 * S)
tag = font("IMFellEnglish-Regular.ttf", 40)
d.text(s(84, 346), "a post-quantum blockchain", font=tag, fill=PAPER)
d.text(s(84, 398), "you run yourself", font=tag, fill=PAPER)
d.text(s(84, 500), "BLOCKULA.APP", font=font("IMFellEnglishSC.ttf", 26), fill=(160, 150, 130))

OUT.parent.mkdir(parents=True, exist_ok=True)
img.resize((W, H), Image.LANCZOS).save(OUT, optimize=True)
print(OUT)
