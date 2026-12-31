#!/usr/bin/env python3
"""Generate the aligned promo images for token-cost-meter.

Run from the repository root with Pillow available:

    uv run --with pillow python scripts/gen-promo-images.py

Needs macOS system fonts (SF Pro / Hiragino Sans GB). It reads the raw UI
captures from image/raw/ and writes the storefront cards into image/:

  hero.png               1200x600  (catalog banner, 2:1)
  statusbar-chip-en.png  1200x750  (16:10)
  session-pane-en.png    1200x750
  statusbar-chip-zh.png  1200x750
  session-pane-zh.png    1200x750

Both READMEs and the catalog gallery expect every card at the same size, so
the files render at one aligned width.
"""
import os
import sys
from PIL import Image, ImageDraw, ImageFilter, ImageFont

REPO = sys.argv[1] if len(sys.argv) > 1 else "."
SRC = os.path.join(REPO, "image", "raw")
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(REPO, "image")

W, H = 1200, 750
BG_TOP = (14, 15, 26)
BG_BOT = (25, 26, 44)
CARD = (29, 31, 51)
CARD_BORDER = (48, 51, 78)
CHIP_BORDER = (52, 55, 84)
TEXT = (242, 243, 250)
MUTED = (158, 163, 184)
DIM = (112, 118, 138)
GOLD = (255, 191, 1)
GOLD_SOFT = (255, 208, 84)

SF = "/System/Library/Fonts/SFNS.ttf"
CN = "/System/Library/Fonts/Hiragino Sans GB.ttc"  # 0 = W3, 2 = W6


def font(size, weight="Regular"):
    f = ImageFont.truetype(SF, size)
    f.set_variation_by_name(weight)
    return f


def cnfont(size, bold=False):
    return ImageFont.truetype(CN, size, index=2 if bold else 0)


def vgrad(w, h, top, bot):
    strip = Image.new("RGB", (1, h))
    for y in range(h):
        t = y / (h - 1)
        strip.putpixel((0, y), tuple(round(top[i] + (bot[i] - top[i]) * t) for i in range(3)))
    return strip.resize((w, h))


def add_glow(img, box, color, alpha=52, blur=110):
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).ellipse(box, fill=alpha)
    mask = mask.filter(ImageFilter.GaussianBlur(blur))
    overlay = Image.new("RGB", img.size, color)
    return Image.composite(overlay, img, mask)


def rounded_mask(w, h, radius, scale=4):
    m = Image.new("L", (w * scale, h * scale), 0)
    ImageDraw.Draw(m).rounded_rectangle(
        [0, 0, w * scale - 1, h * scale - 1], radius=radius * scale, fill=255
    )
    return m.resize((w, h), Image.LANCZOS)


def card(canvas, box, radius=18, fill=CARD, border=CARD_BORDER, shadow=True, shadow_blur=26, shadow_dy=14):
    """Draw a rounded card (with optional soft shadow and 1px border) onto a RGB canvas."""
    x, y, w, h = box
    if shadow:
        sh = Image.new("L", canvas.size, 0)
        ImageDraw.Draw(sh).rounded_rectangle(
            [x + 2, y + shadow_dy, x + w - 2, y + h + shadow_dy], radius=radius, fill=190
        )
        sh = sh.filter(ImageFilter.GaussianBlur(shadow_blur))
        canvas = Image.composite(Image.new("RGB", canvas.size, (4, 5, 12)), canvas, sh)
    if fill is not None:
        mask = rounded_mask(w, h, radius)
        layer = Image.new("RGB", (w, h), fill)
        canvas.paste(layer, (x, y), mask)
    if border is not None:
        s = 4
        m = Image.new("L", (w * s, h * s), 0)
        d = ImageDraw.Draw(m)
        d.rounded_rectangle([0, 0, w * s - 1, h * s - 1], radius=radius * s, fill=255)
        d.rounded_rectangle([s, s, w * s - 1 - s, h * s - 1 - s], radius=max(radius * s - s, 0), fill=0)
        m = m.resize((w, h), Image.LANCZOS)
        canvas.paste(Image.new("RGB", (w, h), border), (x, y), m)
    return canvas


def paste_rounded(canvas, src_img, box, radius=12, border=None):
    x, y, w, h = box
    img = src_img.resize((w, h), Image.LANCZOS)
    canvas.paste(img, (x, y), rounded_mask(w, h, radius))
    if border:
        s = 4
        m = Image.new("L", (w * s, h * s), 0)
        d = ImageDraw.Draw(m)
        d.rounded_rectangle([0, 0, w * s - 1, h * s - 1], radius=radius * s, fill=255)
        d.rounded_rectangle([s, s, w * s - 1 - s, h * s - 1 - s], radius=max(radius * s - s, 0), fill=0)
        m = m.resize((w, h), Image.LANCZOS)
        canvas.paste(Image.new("RGB", (w, h), border), (x, y), m)
    return canvas


def text(d, xy, txt, f, fill, anchor="la"):
    d.text(xy, txt, font=f, fill=fill, anchor=anchor)


def tracked(d, xy, txt, f, fill, spacing=2.4):
    x, y = xy
    for ch in txt:
        d.text((x, y), ch, font=f, fill=fill)
        x += d.textlength(ch, font=f) + spacing
    return x


def wrap(d, txt, f, max_w):
    words = txt.split()
    lines, cur = [], ""
    for wd in words:
        test = (cur + " " + wd).strip()
        if d.textlength(test, font=f) <= max_w:
            cur = test
        else:
            lines.append(cur)
            cur = wd
    if cur:
        lines.append(cur)
    return lines


def load_chip(locale):
    im = Image.open(os.path.join(SRC, f"statusbar-chip-{locale}.png")).convert("RGB")
    w, h = im.size
    px = im.load()
    # the capture has a black band under the status bar; cut at the first row whose average < 12
    cut = h
    for y in range(h):
        row = [sum(px[x, y]) for x in range(0, w, 9)]
        if sum(row) / len(row) / 3 < 12:
            cut = y
            break
    chip = im.crop((0, 0, w, cut))
    # the capture is clipped flush at the right edge; pad it with its own background
    pad = 22
    padded = Image.new("RGB", (w + pad, cut))
    padded.paste(chip, (0, 0))
    for y in range(cut):
        c = chip.getpixel((3, y))
        for x in range(w, w + pad):
            padded.putpixel((x, y), c)
    return padded, cut


def chip_segments(chip):
    w, h = chip.size
    px = chip.load()
    cols = []
    for x in range(w):
        on = any(sum(px[x, y]) > 140 for y in range(0, h - 4))
        cols.append(on)
    segs, start, gap = [], None, 0
    for x, on in enumerate(cols):
        if on:
            if start is None:
                start = x
            gap = 0
        elif start is not None:
            gap += 1
            if gap > 8:
                segs.append((start, x - gap))
                start = None
    if start is not None:
        segs.append((start, w - 1))
    # merge segments into value groups separated by dots (dot segments are <= 6px wide)
    groups, cur = [], None
    for a, b in segs:
        if b - a <= 6:
            if cur is not None:
                groups.append(cur)
                cur = None
            continue
        if cur is None:
            cur = [a, b]
        else:
            cur[1] = b
    if cur is not None:
        groups.append(cur)
    return groups


def base_canvas(w=W, h=H, glow_box=None):
    c = vgrad(w, h, BG_TOP, BG_BOT)
    if glow_box:
        c = add_glow(c, glow_box, (102, 76, 10), alpha=72, blur=160)
    return c


def annotate_chip(locale):
    en = locale == "en"
    chip, cut = load_chip(locale)
    groups = chip_segments(chip)
    c = base_canvas(glow_box=(140, -380, 1060, 250))
    d = ImageDraw.Draw(c)
    if en:
        text(d, (84, 84), "Live in the status bar", font(46, "Semibold"), TEXT)
        text(d, (84, 150), "Input / output tokens, session cost, cache hit rate, today's total.",
             font(24, "Regular"), MUTED)
        labels = ["tokens in / out", "session cost", "cache hit", "today"]
        note = "Hover for details  ·  click for the full ledger"
    else:
        text(d, (84, 84), "状态栏实时显示", cnfont(46, True), TEXT)
        text(d, (84, 152), "输入 / 输出 token、本次会话花费、缓存命中率、今日累计。", cnfont(24), MUTED)
        labels = ["输入 / 输出", "会话花费", "缓存命中", "今日累计"]
        note = "悬停查看详情  ·  点击打开完整账本"

    cw, chh = 1040, round(cut * 1040 / chip.size[0])
    cx, cy = 80, 322
    card_box = (cx - 16, cy - 42, cw + 32, chh + 42 + 78)
    c = card(c, card_box, radius=18)
    c = paste_rounded(c, chip, (cx, cy, cw, chh), radius=10, border=CHIP_BORDER)
    d = ImageDraw.Draw(c)
    k = cw / chip.size[0]
    lf = font(21, "Medium") if en else cnfont(21)
    # group centers, scaled (groups are separated by the dot glyphs)
    centers = [((a + b) / 2) * k + cx for a, b in groups]
    if len(centers) != len(labels):
        raise SystemExit(f"{locale}: expected {len(labels)} chip groups, got {len(centers)}: {groups}")
    for (lbl, xc) in zip(labels, centers):
        text(d, (xc, cy + chh + 26), lbl, lf, MUTED, anchor="ma")
    nf = font(21, "Regular") if en else cnfont(21)
    text(d, (84, 654), note, nf, DIM)
    return c


def pane_card(locale):
    en = locale == "en"
    src = Image.open(os.path.join(SRC, f"session-pane-{locale}.png")).convert("RGB")
    sw, sh = src.size
    c = base_canvas(glow_box=(280, -360, 1180, 290))
    ph = 626
    pw = round(sw * ph / sh)
    px, py = 84, 62
    c = card(c, (px - 14, py - 14, pw + 28, ph + 28), radius=22, fill=(20, 21, 34), border=CARD_BORDER)
    c = paste_rounded(c, src, (px, py, pw, ph), radius=14, border=CHIP_BORDER)
    d = ImageDraw.Draw(c)
    x = px + pw + 66
    if en:
        tracked(d, (x, 96), "SESSION PANE", font(20, "Semibold"), GOLD, spacing=3.0)
        text(d, (x, 138), "Every number,", font(46, "Semibold"), TEXT)
        text(d, (x, 196), "and where it came from.", font(46, "Semibold"), TEXT)
        items = [
            ("$12.45", "This session's cost, with its rate source named"),
            ("97%", "Prompt-cache hit rate"),
            ("$65.73", "Saved by cached input"),
        ]
    else:
        tracked(d, (x, 96), "会话面板", cnfont(20, True), GOLD, spacing=3.0)
        text(d, (x, 140), "每个数字，", cnfont(46, True), TEXT)
        text(d, (x, 200), "都标明来源。", cnfont(46, True), TEXT)
        items = [
            ("$12.45", "本次会话花费，注明计价来源"),
            ("97%", "提示词缓存命中率"),
            ("$65.73", "缓存省下的金额"),
        ]
    y = 300
    vf = font(42, "Semibold")
    df = font(22, "Regular") if en else cnfont(22)
    for val, desc in items:
        text(d, (x, y), val, vf, GOLD)
        text(d, (x, y + 54), desc, df, MUTED)
        y += 128
    return c


def hero():
    w, h = 1200, 600
    c = base_canvas(w, h, glow_box=(360, -300, 1320, 360))
    d = ImageDraw.Draw(c)
    # pill
    pf = font(16, "Bold")
    pill_txt = "HERMES DESKTOP PLUGIN"
    tw = len(pill_txt) * 0  # computed below by tracked helper
    # measure tracked width
    width = sum(d.textlength(ch, font=pf) + 2.2 for ch in pill_txt) - 2.2
    px, py, ph = 80, 124, 40
    pill_m = rounded_mask(round(width) + 44, ph, ph // 2)
    pill = Image.new("RGB", (round(width) + 44, ph), (46, 40, 28))
    c.paste(pill, (px, py), pill_m)
    c = card(c, (px, py, round(width) + 44, ph), radius=ph // 2, fill=None, border=(120, 94, 24),
             shadow=False)
    d = ImageDraw.Draw(c)
    tracked(d, (px + 22, py + 11), pill_txt, pf, GOLD_SOFT, spacing=2.2)
    text(d, (80, 178), "Token & Cost Meter", font(64, "Bold"), TEXT)
    sf = font(25, "Regular")
    for i, line in enumerate(wrap(d, "Live token usage, USD cost, and prompt-cache savings — with a per-day ledger that survives restarts.", sf, 640)):
        text(d, (80, 266 + i * 38), line, sf, MUTED)

    # chip strip card, bottom-left
    chip, cut = load_chip("en")
    cw, chh = 560, round(cut * 560 / chip.size[0])
    cx, cy = 96, 380
    c = card(c, (cx - 18, cy - 18, cw + 36, chh + 36), radius=16)
    c = paste_rounded(c, chip, (cx, cy, cw, chh), radius=9, border=CHIP_BORDER)

    # pane, right side
    src = Image.open(os.path.join(SRC, "session-pane-en.png")).convert("RGB")
    sw, sh = src.size
    ph2 = 420
    pw2 = round(sw * ph2 / sh)
    px2, py2 = 1200 - pw2 - 44, 112
    c = card(c, (px2 - 12, py2 - 12, pw2 + 24, ph2 + 24), radius=20, fill=(20, 21, 34), border=CARD_BORDER)
    c = paste_rounded(c, src, (px2, py2, pw2, ph2), radius=13, border=CHIP_BORDER)
    return c


def main():
    os.makedirs(OUT, exist_ok=True)
    outputs = {
        "hero.png": hero(),
        "statusbar-chip-en.png": annotate_chip("en"),
        "session-pane-en.png": pane_card("en"),
        "statusbar-chip-zh.png": annotate_chip("zh"),
        "session-pane-zh.png": pane_card("zh"),
    }
    for name, im in outputs.items():
        path = os.path.join(OUT, name)
        im.save(path, optimize=True)
        print(name, im.size, os.path.getsize(path))


if __name__ == "__main__":
    main()
