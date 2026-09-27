#!/usr/bin/env python3
"""Рисует иконки Kilin: пузырь сообщения на градиенте.

Наборы в Kilin/Assets.xcassets:
  AppIcon       — основная, белый пузырь на чёрном (+ тёмная и тонированная);
  AppIconLight  — чёрный пузырь на белом;
  AppIconAuto   — «как в системе»: белая в светлой теме, чёрная в тёмной;
  icon-preview-*— миниатюры для выбора иконки в настройках.

Запуск из ios-app/: python3 Tools/app-icons.py  (нужны pillow и numpy).
"""
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

S = 1024
K = 4  # сглаживание: рисуем в 4 раза крупнее
ASSETS = Path(__file__).resolve().parent.parent / "Kilin" / "Assets.xcassets"


def bez(p0, p1, p2, p3, n=64):
    pts = []
    for i in range(n + 1):
        t = i / n
        a, b, c, d = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t ** 2, t ** 3
        pts.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
                    a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))
    return pts


def bubble_mask():
    """Пузырь как в «Сообщениях»: чуть квадратный овал и хвостик слева внизу."""
    m = Image.new("L", (S * K, S * K), 0)
    d = ImageDraw.Draw(m)
    cx, cy, rx, ry, n = 512, 490, 322, 258, 2.15

    def edge(deg):
        a = math.radians(deg)
        c, s = math.cos(a), math.sin(a)
        return (cx + rx * math.copysign(abs(c) ** (2 / n), c),
                cy + ry * math.copysign(abs(s) ** (2 / n), s))

    d.polygon([(x * K, y * K) for x, y in (edge(i / 2) for i in range(720))], fill=255)
    p_out, p_in = edge(146), edge(110)
    q = edge(145.5)
    tl = math.hypot(q[0] - p_out[0], q[1] - p_out[1])
    c1 = (p_out[0] + 40 * (q[0] - p_out[0]) / tl, p_out[1] + 40 * (q[1] - p_out[1]) / tl)
    tail = bez(p_out, c1, (272, 772), (228, 802)) + bez((228, 802), (300, 804), (352, 780), p_in) + [(cx, cy)]
    d.polygon([(x * K, y * K) for x, y in tail], fill=255)
    # скругляет кончик хвостика и стыки
    m = m.filter(ImageFilter.GaussianBlur(5 * K)).point(lambda v: 255 if v >= 128 else 0)
    return np.asarray(m.resize((S, S), Image.LANCZOS), np.float32)[..., None] / 255


def gradient(top, bottom):
    y, x = np.mgrid[0:S, 0:S].astype(np.float32)
    t = np.clip((0.8 * y + 0.2 * x) / S, 0, 1)[..., None]
    top, bottom = np.array(top, np.float32), np.array(bottom, np.float32)
    return top + (bottom - top) * t


MASK = bubble_mask()
RNG = np.random.default_rng(7)


def render(bg, fg):
    img = gradient(*bg) * (1 - MASK) + gradient(*fg) * MASK
    img += RNG.uniform(-0.5, 0.5, img.shape)  # без полос на градиенте
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB")


BLACK = render(((72, 72, 76), (0, 0, 0)), ((255, 255, 255), (226, 226, 230)))
BLACK_DARK = render(((28, 28, 30), (0, 0, 0)), ((245, 245, 247), (205, 205, 210)))
WHITE = render(((255, 255, 255), (222, 222, 227)), ((58, 58, 62), (0, 0, 0)))
TINTED = render(((40, 40, 40), (0, 0, 0)), ((255, 255, 255), (225, 225, 225))).convert("L")


def icon_set(name, any_, dark=None, tinted=None):
    folder = ASSETS / f"{name}.appiconset"
    folder.mkdir(exist_ok=True)
    images = []
    for suffix, image, appearance in (("", any_, None), ("-Dark", dark, "dark"), ("-Tinted", tinted, "tinted")):
        if image is None:
            continue
        filename = f"{name}{suffix}.png"
        image.save(folder / filename, optimize=True)
        entry = {"filename": filename, "idiom": "universal", "platform": "ios", "size": "1024x1024"}
        if appearance:
            entry = {"appearances": [{"appearance": "luminosity", "value": appearance}], **entry}
        images.append(entry)
    write_contents(folder, images)


def preview(name, image):
    folder = ASSETS / f"{name}.imageset"
    folder.mkdir(exist_ok=True)
    image.resize((216, 216), Image.LANCZOS).save(folder / f"{name}.png", optimize=True)
    write_contents(folder, [{"filename": f"{name}.png", "idiom": "universal"}])


def write_contents(folder, images):
    contents = {"images": images, "info": {"author": "xcode", "version": 1}}
    (folder / "Contents.json").write_text(json.dumps(contents, indent=2, ensure_ascii=False) + "\n")


icon_set("AppIcon", BLACK, BLACK_DARK, TINTED)
icon_set("AppIconLight", WHITE, tinted=TINTED)
icon_set("AppIconAuto", WHITE, BLACK_DARK, TINTED)
preview("icon-preview-dark", BLACK)
preview("icon-preview-light", WHITE)
