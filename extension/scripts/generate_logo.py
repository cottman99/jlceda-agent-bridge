"""Generate a crisp 256x256 1:1 PNG icon for the JLCEDA Pro extension.

Uses only the Python standard library (zlib + struct) so it runs reliably
without Pillow or native graphics libraries.
"""

from __future__ import annotations

import math
import pathlib
import struct
import zlib

WIDTH = 256
HEIGHT = 256


def clamp_byte(value: float) -> int:
    return max(0, min(255, int(round(value))))


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def blend(dst: tuple[float, float, float, float], src: tuple[float, float, float, float]) -> tuple[float, float, float, float]:
    sr, sg, sb, sa = src
    dr, dg, db, da = dst
    out_a = sa + da * (1.0 - sa)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    r = (sr * sa + dr * da * (1.0 - sa)) / out_a
    g = (sg * sa + dg * da * (1.0 - sa)) / out_a
    b = (sb * sa + db * da * (1.0 - sa)) / out_a
    return (r, g, b, out_a)


def sdf_rounded_rect(x: float, y: float, cx: float, cy: float, hw: float, hh: float, r: float) -> float:
    dx = abs(x - cx) - (hw - r)
    dy = abs(y - cy) - (hh - r)
    outside = math.hypot(max(dx, 0.0), max(dy, 0.0))
    inside = min(max(dx, dy), 0.0)
    return outside + inside - r


def sdf_segment(px: float, py: float, ax: float, ay: float, bx: float, by: float) -> float:
    vx = bx - ax
    vy = by - ay
    wx = px - ax
    wy = py - ay
    denom = vx * vx + vy * vy
    t = 0.0 if denom <= 1e-9 else max(0.0, min(1.0, (wx * vx + wy * vy) / denom))
    cx = ax + t * vx
    cy = ay + t * vy
    return math.hypot(px - cx, py - cy)


def sdf_star4(x: float, y: float, cx: float, cy: float, r: float) -> float:
    dx = abs(x - cx)
    dy = abs(y - cy)
    # 4-point AI spark using superellipse p=0.55
    n = 0.58
    val = ((dx / r) ** n + (dy / r) ** n) ** (1.0 / n)
    return (val - 1.0) * r * 0.65


def coverage(dist: float, feather: float = 1.35) -> float:
    if dist <= -feather:
        return 1.0
    if dist >= feather:
        return 0.0
    return 0.5 - dist / (2.0 * feather)


def render_icon() -> bytes:
    rows = bytearray()

    traces = [
        # Left PCB traces leading into central AI capsule
        (34, 86, 66, 86),
        (66, 86, 80, 100),
        (34, 128, 72, 128),
        (34, 170, 66, 170),
        (66, 170, 80, 156),
        # Right PCB traces
        (222, 86, 190, 86),
        (190, 86, 176, 100),
        (222, 128, 184, 128),
        (222, 170, 190, 170),
        (190, 170, 176, 156),
    ]
    vias = [
        (34, 86),
        (34, 128),
        (34, 170),
        (222, 86),
        (222, 128),
        (222, 170),
    ]

    for y in range(HEIGHT):
        rows.append(0)  # PNG filter type 0 (None)
        for x in range(WIDTH):
            px = x + 0.5
            py = y + 0.5
            color = (0.0, 0.0, 0.0, 0.0)

            # Outer rounded-square badge with deep navy-to-indigo PCB gradient
            d_bg = sdf_rounded_rect(px, py, 128.0, 128.0, 116.0, 116.0, 44.0)
            a_bg = coverage(d_bg)
            if a_bg > 0.0:
                t = (px * 0.45 + py * 0.55) / 256.0
                r = lerp(13.0, 26.0, t)
                g = lerp(24.0, 48.0, t)
                b = lerp(58.0, 96.0, t)
                # Subtle radial cyan glow near center
                dist_c = math.hypot(px - 128.0, py - 120.0) / 145.0
                glow = max(0.0, 1.0 - dist_c) ** 2.1
                r += glow * 14.0
                g += glow * 52.0
                b += glow * 78.0
                color = blend(color, (r, g, b, a_bg))

                # Crisp subtle inner border
                d_border = abs(d_bg + 3.0) - 1.5
                a_border = coverage(d_border) * 0.45
                if a_border > 0.0:
                    color = blend(color, (94.0, 214.0, 255.0, a_border * a_bg))

            # Copper-cyan PCB traces
            trace_d = 1e9
            for ax, ay, bx, by in traces:
                trace_d = min(trace_d, sdf_segment(px, py, ax, ay, bx, by) - 4.5)
            a_trace = coverage(trace_d) * a_bg
            if a_trace > 0.0:
                color = blend(color, (56.0, 206.0, 242.0, a_trace * 0.88))

            # Gold-ringed PCB vias
            for vx, vy in vias:
                dv = math.hypot(px - vx, py - vy)
                a_pad = coverage(dv - 9.5) * a_bg
                if a_pad > 0.0:
                    color = blend(color, (245.0, 194.0, 82.0, a_pad))
                a_hole = coverage(dv - 4.2) * a_bg
                if a_hole > 0.0:
                    color = blend(color, (15.0, 28.0, 62.0, a_hole))

            # Central glowing AI Context Capsule pill
            d_cap = sdf_rounded_rect(px, py, 128.0, 128.0, 62.0, 42.0, 40.0)
            a_cap = coverage(d_cap)
            if a_cap > 0.0:
                u = max(0.0, min(1.0, (px - 66.0) / 124.0))
                cr = lerp(34.0, 99.0, u)
                cg = lerp(197.0, 130.0, u)
                cb = lerp(245.0, 255.0, u)
                color = blend(color, (cr, cg, cb, a_cap))

            # Capsule inner dark glass surface
            d_inner = sdf_rounded_rect(px, py, 128.0, 128.0, 54.0, 34.0, 32.0)
            a_inner = coverage(d_inner)
            if a_inner > 0.0:
                color = blend(color, (15.0, 26.0, 56.0, a_inner * 0.92))

            # Left clipboard/copy stacked-card emblem inside capsule
            d_card_back = sdf_rounded_rect(px, py, 107.0, 123.0, 11.0, 13.0, 3.0)
            a_card_back = coverage(abs(d_card_back) - 1.8)
            if a_card_back > 0.0:
                color = blend(color, (125.0, 224.0, 255.0, a_card_back * 0.85))

            d_card_front = sdf_rounded_rect(px, py, 114.0, 131.0, 11.0, 13.0, 3.0)
            a_card_fill = coverage(d_card_front)
            if a_card_fill > 0.0:
                color = blend(color, (20.0, 38.0, 78.0, a_card_fill))
            a_card_stroke = coverage(abs(d_card_front) - 2.0)
            if a_card_stroke > 0.0:
                color = blend(color, (232.0, 248.0, 255.0, a_card_stroke))

            # Right AI four-point sparkle inside capsule
            d_star = sdf_star4(px, py, 150.0, 126.0, 19.0)
            a_star = coverage(d_star)
            if a_star > 0.0:
                color = blend(color, (255.0, 214.0, 102.0, a_star))

            d_spark2 = sdf_star4(px, py, 165.0, 109.0, 7.5)
            a_spark2 = coverage(d_spark2)
            if a_spark2 > 0.0:
                color = blend(color, (148.0, 236.0, 255.0, a_spark2))

            rows.append(clamp_byte(color[0]))
            rows.append(clamp_byte(color[1]))
            rows.append(clamp_byte(color[2]))
            rows.append(clamp_byte(color[3] * 255.0))

    return encode_png(WIDTH, HEIGHT, bytes(rows))


def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def encode_png(width: int, height: int, raw_scanlines: bytes) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)  # 8-bit RGBA
    idat = zlib.compress(raw_scanlines, level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", idat)
        + png_chunk(b"IEND", b"")
    )


def main() -> None:
    root = pathlib.Path(__file__).resolve().parent.parent
    out_path = root / "images" / "logo.png"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    png_bytes = render_icon()
    out_path.write_bytes(png_bytes)
    print(f"Generated {out_path} ({len(png_bytes)} bytes, {WIDTH}x{HEIGHT} RGBA PNG)")


if __name__ == "__main__":
    main()
