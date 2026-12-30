#!/usr/bin/env python3
"""Make all app icons from one square source image.
Usage: python3 tools/make-icons.py <source.png>   (then: cd web && npx vite build)
Writes web/public/icon-{48,192,512}.png, icon-maskable-512.png, apple-touch-icon.png and the Android launcher icons
(web/android/app/src/main/res/mipmap-*). The APK needs a rebuild to pick up new launcher icons."""
import sys
from PIL import Image

src = Image.open(sys.argv[1]).convert('RGBA')
w, h = src.size
side = min(w, h)
src = src.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2))
out = 'web/public/'
for n in (48, 192, 512):
    src.resize((n, n), Image.LANCZOS).save(f'{out}icon-{n}.png', optimize=True)
src.resize((180, 180), Image.LANCZOS).save(f'{out}apple-touch-icon.png', optimize=True)
# Maskable: Android crops to a circle (safe zone = inner 80%), so shrink the art onto the same background.
bg = src.getpixel((4, 4))
m = Image.new('RGBA', (512, 512), bg)
inner = src.resize((450, 450), Image.LANCZOS)
m.paste(inner, (31, 31), inner)
m.save(f'{out}icon-maskable-512.png', optimize=True)

# Android launcher icons
import os
from PIL import ImageDraw
res = 'web/android/app/src/main/res/'
if os.path.isdir(res):
    dens = {'mdpi': 1, 'hdpi': 1.5, 'xhdpi': 2, 'xxhdpi': 3, 'xxxhdpi': 4}
    for d, k in dens.items():
        n = round(48 * k)
        icon = src.resize((n, n), Image.LANCZOS)
        icon.save(f'{res}mipmap-{d}/ic_launcher.png', optimize=True)
        mask = Image.new('L', (n * 4, n * 4), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, n * 4 - 1, n * 4 - 1), fill=255)
        rnd = Image.new('RGBA', (n, n), (0, 0, 0, 0))
        rnd.paste(icon, (0, 0), mask.resize((n, n), Image.LANCZOS))
        rnd.save(f'{res}mipmap-{d}/ic_launcher_round.png', optimize=True)
        # adaptive foreground: 108dp canvas, art in the middle 72dp (phones crop to circles, squircles...)
        f = round(108 * k)
        fg = Image.new('RGBA', (f, f), bg)
        a = round(f * 0.70)
        art = src.resize((a, a), Image.LANCZOS)
        fg.paste(art, ((f - a) // 2, (f - a) // 2), art)
        fg.save(f'{res}mipmap-{d}/ic_launcher_foreground.png', optimize=True)
    with open(f'{res}values/ic_launcher_background.xml', 'w') as fh:
        fh.write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#%02X%02X%02X</color>\n</resources>\n' % bg[:3])
print('icons written from', sys.argv[1], 'background', bg)
