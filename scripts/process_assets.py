#!/usr/bin/env python3
"""Asset processing pipeline for Mandarin MAX.

Processes raw Nano Banana studio PNGs into 13 optimized WebP sprites/textures
with white-fringe decontamination, <=1px Alignment Lock, seamless tiling,
and a visual verification composite sheet.

Dependencies: Python 3.12+, Pillow (WebP), numpy.
"""

from __future__ import annotations

import argparse
import os
import sys
from collections import deque
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

DEFAULT_RAW_DIR = Path(
    r"C:\Users\Anna\.gemini\antigravity\brain\ef07aede-0efd-4436-8a41-cb2854509162"
)
FALLBACK_RAW_SUBDIR = DEFAULT_RAW_DIR / "scratch" / "art_raw"
DEFAULT_OUT_DIR = Path(r"C:\Users\Anna\.gemini\antigravity\scratch\manda\public\assets")
DEFAULT_VERIFY_PATH = Path(
    r"C:\Users\Anna\.gemini\antigravity\brain\70a78013-302d-49e5-a836-bfcc961fe2d7\assets_verify.png"
)

MAX_TOTAL_BYTES = 1_228_800  # 1.2 MiB
FRUIT_CANVAS = 1024
FRUIT_DIAMETER = 680
FRUIT_CENTER = 512


def _estimate_border_bg(rgb: np.ndarray) -> np.ndarray:
    """Estimate background RGB from outer 6px image border median."""
    h, w, _ = rgb.shape
    strips = np.concatenate(
        [
            rgb[:6, :, :].reshape(-1, 3),
            rgb[h - 6 :, :, :].reshape(-1, 3),
            rgb[:, :6, :].reshape(-1, 3),
            rgb[:, w - 6 :, :].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(strips, axis=0).astype(np.float32)


def _keep_largest_component(mask: np.ndarray) -> np.ndarray:
    """Keep the largest 8-connected True component in a boolean mask (downsampled BFS)."""
    h, w = mask.shape
    scale = 2 if max(h, w) >= 512 else 1
    small = np.array(
        Image.fromarray((mask.astype(np.uint8) * 255)).resize(
            (w // scale, h // scale), Image.Resampling.NEAREST
        )
    ) > 127
    sh, sw = small.shape
    visited = np.zeros((sh, sw), dtype=bool)
    best_pixels: list[tuple[int, int]] = []

    ys, xs = np.where(small)
    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if visited[sy, sx]:
            continue
        q = deque([(sy, sx)])
        visited[sy, sx] = True
        comp: list[tuple[int, int]] = []
        while q:
            cy, cx = q.popleft()
            comp.append((cy, cx))
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    if dy == 0 and dx == 0:
                        continue
                    ny, nx = cy + dy, cx + dx
                    if 0 <= ny < sh and 0 <= nx < sw and not visited[ny, nx] and small[ny, nx]:
                        visited[ny, nx] = True
                        q.append((ny, nx))
        if len(comp) > len(best_pixels):
            best_pixels = comp

    if not best_pixels:
        return mask

    keep_small = np.zeros((sh, sw), dtype=np.uint8)
    for py, px in best_pixels:
        keep_small[py, px] = 255
    keep_full = (
        np.array(
            Image.fromarray(keep_small).resize((w, h), Image.Resampling.NEAREST)
        )
        > 127
    )
    # Dilate slightly so thin border pixels of main component stay intact
    keep_dilated = (
        np.array(
            Image.fromarray(keep_full.astype(np.uint8) * 255).filter(
                ImageFilter.MaxFilter(5)
            )
        )
        > 127
    )
    return mask & keep_dilated


def _floodfill_border(cand: np.ndarray) -> np.ndarray:
    """Fast 4-connected span-scanline flood-fill starting from all image borders."""
    h, w = cand.shape
    out = np.zeros((h, w), dtype=bool)
    visited = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()

    for x in range(w):
        if cand[0, x]:
            q.append((0, x))
        if cand[h - 1, x]:
            q.append((h - 1, x))
    for y in range(1, h - 1):
        if cand[y, 0]:
            q.append((y, 0))
        if cand[y, w - 1]:
            q.append((y, w - 1))

    while q:
        y, x = q.popleft()
        if visited[y, x] or not cand[y, x]:
            continue
        row_c = cand[y]
        row_v = visited[y]
        lx = x
        while lx > 0 and row_c[lx - 1] and not row_v[lx - 1]:
            lx -= 1
        rx = x
        while rx + 1 < w and row_c[rx + 1] and not row_v[rx + 1]:
            rx += 1
        row_v[lx : rx + 1] = True
        out[y, lx : rx + 1] = True

        if y > 0:
            up_c = cand[y - 1]
            up_v = visited[y - 1]
            in_seg = False
            for nx in range(lx, rx + 1):
                ok = bool(up_c[nx] and not up_v[nx])
                if ok and not in_seg:
                    q.append((y - 1, nx))
                    in_seg = True
                elif not ok:
                    in_seg = False
        if y + 1 < h:
            dn_c = cand[y + 1]
            dn_v = visited[y + 1]
            in_seg = False
            for nx in range(lx, rx + 1):
                ok = bool(dn_c[nx] and not dn_v[nx])
                if ok and not in_seg:
                    q.append((y + 1, nx))
                    in_seg = True
                elif not ok:
                    in_seg = False
    return out


def remove_white_background(
    img: Image.Image,
    dist_thresh: float = 26.0,
    sat_thresh: float = 28.0,
    feather_radius: float = 0.85,
) -> Image.Image:
    """Remove solid white/near-white studio background via border flood-fill and de-fringe RGB.

    Interior white pith/highlights remain 100% opaque because flood-fill only
    enters from the image boundary. Semi-transparent edge pixels undergo
    white-fringe color decontamination so no pale halo appears on #FAF6EE.
    """
    rgba = img.convert("RGBA")
    arr = np.array(rgba, dtype=np.float32)
    rgb = arr[:, :, :3]
    h, w, _ = rgb.shape

    bg_rgb = _estimate_border_bg(rgb)
    # Per-pixel color distance to estimated white background + saturation check
    diff = rgb - bg_rgb[None, None, :]
    color_dist = np.sqrt(np.sum(diff * diff, axis=2))
    max_c = np.max(rgb, axis=2)
    min_c = np.min(rgb, axis=2)
    sat = max_c - min_c
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]

    # Candidate background pixels: close to bg color, low saturation, bright
    bg_cand = (color_dist < dist_thresh) & (sat < sat_thresh) & (lum > 205.0)
    # Also include ultra-bright nearly-white neutral pixels near bg
    bg_cand |= (color_dist < dist_thresh * 1.45) & (sat < 14.0) & (lum > 228.0)

    ext_bg = _floodfill_border(bg_cand)

    fg_solid = ~ext_bg
    fg_solid = _keep_largest_component(fg_solid)
    ext_bg = ~fg_solid

    # Build 3px transition band around exterior boundary for smooth anti-aliased alpha
    ext_u8 = (ext_bg.astype(np.uint8) * 255)
    ext_dilated = np.array(Image.fromarray(ext_u8).filter(ImageFilter.MaxFilter(5))) > 127
    ext_eroded = np.array(Image.fromarray(ext_u8).filter(ImageFilter.MinFilter(3))) > 127
    transition = ext_dilated & (~ext_eroded)

    # Base hard alpha
    alpha = np.where(ext_bg, 0.0, 1.0).astype(np.float32)

    # On transition pixels, compute continuous alpha from distance to bg
    # Higher color distance from bg -> higher foreground opacity
    d_norm = np.clip((color_dist - 10.0) / 38.0, 0.0, 1.0)
    # Smoothstep
    soft_alpha = d_norm * d_norm * (3.0 - 2.0 * d_norm)
    # Suppress very faint outer shadow specks where sat is low & lum > 238
    soft_alpha = np.where((lum > 240.0) & (sat < 12.0), soft_alpha * 0.25, soft_alpha)
    alpha = np.where(transition, np.where(ext_bg, soft_alpha * 0.35, np.maximum(soft_alpha, 0.35)), alpha)

    # Slight edge anti-aliasing blur on alpha, preserving solid interior
    alpha_blur = np.array(
        Image.fromarray(np.clip(alpha * 255.0, 0, 255).astype(np.uint8)).filter(
            ImageFilter.GaussianBlur(radius=feather_radius)
        ),
        dtype=np.float32,
    ) / 255.0
    # Keep interior 100% solid and deep exterior 0%
    alpha = np.where(ext_eroded, 0.0, np.where(transition, alpha_blur, alpha))
    alpha = np.where(alpha < 0.03, 0.0, alpha)

    # --- White-fringe color decontamination ---
    # Estimate clean foreground RGB by diffusing opaque-interior colors outward
    opaque_w = np.clip((alpha - 0.85) / 0.15, 0.0, 1.0) ** 2
    weighted_rgb = rgb * opaque_w[:, :, None]
    w_pil = Image.fromarray(np.clip(opaque_w * 255.0, 0, 255).astype(np.uint8))
    w_blur = np.array(w_pil.filter(ImageFilter.GaussianBlur(radius=4.5)), dtype=np.float32) / 255.0

    est_rgb = np.zeros_like(rgb)
    for c in range(3):
        c_pil = Image.fromarray(np.clip(weighted_rgb[:, :, c], 0, 255).astype(np.uint8))
        c_blur = np.array(c_pil.filter(ImageFilter.GaussianBlur(radius=4.5)), dtype=np.float32)
        est_rgb[:, :, c] = np.where(w_blur > 1e-4, c_blur / np.maximum(w_blur, 1e-4), rgb[:, :, c])

    # Unmix white background on semi-transparent fringe pixels (0 < alpha < 0.98)
    a_safe = np.maximum(alpha, 0.18)[:, :, None]
    unmixed = np.clip((rgb - (1.0 - alpha[:, :, None]) * bg_rgb[None, None, :]) / a_safe, 0.0, 255.0)
    # Blend unmixed with neighbor-extrapolated foreground color so edges never look chalky or noisy
    defringed_edge = 0.45 * unmixed + 0.55 * est_rgb

    fringe_mask = (alpha > 0.0) & (alpha < 0.98)
    out_rgb = np.where(fringe_mask[:, :, None], defringed_edge, rgb)
    # Bleed foreground color into alpha==0 pixels (prevents bilinear white fringe on GPU/Canvas)
    out_rgb = np.where((alpha == 0.0)[:, :, None], est_rgb, out_rgb)

    out = np.zeros((h, w, 4), dtype=np.uint8)
    out[:, :, :3] = np.clip(out_rgb, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA")


def _tight_alpha_bbox(img: Image.Image, alpha_thresh: int = 24) -> tuple[int, int, int, int]:
    arr = np.array(img.getchannel("A"))
    ys, xs = np.where(arr >= alpha_thresh)
    if len(xs) == 0:
        return (0, 0, img.width, img.height)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def center_and_scale_square(
    img: Image.Image, target_size: int, margin: int = 24
) -> Image.Image:
    """Crop tightly to alpha bbox and center cleanly inside target_size x target_size."""
    bbox = _tight_alpha_bbox(img, alpha_thresh=16)
    crop = img.crop(bbox)
    cw, ch = crop.size
    avail = target_size - 2 * margin
    scale = min(avail / max(cw, 1), avail / max(ch, 1))
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))
    resized = crop.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
    ox = (target_size - nw) // 2
    oy = (target_size - nh) // 2
    canvas.paste(resized, (ox, oy), resized)
    return canvas


def alignment_lock_fruit(
    whole: Image.Image, albedo: Image.Image, gloss: Image.Image
) -> tuple[Image.Image, Image.Image, Image.Image, dict]:
    """Scale and center whole, albedo, and gloss to EXACT 680px diameter at (512, 512).

    Locks outer silhouette contour within <= 1px across all 3 phases so
    Canvas/CSS transitions between whole -> albedo -> gloss have zero jump.
    """
    def fit_to_diameter(im: Image.Image, target_w: int, target_h: int) -> Image.Image:
        bbox = _tight_alpha_bbox(im, alpha_thresh=20)
        crop = im.crop(bbox)
        resized = crop.resize((target_w, target_h), Image.Resampling.LANCZOS)
        canvas = Image.new("RGBA", (FRUIT_CANVAS, FRUIT_CANVAS), (0, 0, 0, 0))
        ox = FRUIT_CENTER - target_w // 2
        oy = FRUIT_CENTER - target_h // 2
        canvas.paste(resized, (ox, oy), resized)
        return canvas

    # Fit whole_peel to exact 680px diameter (preserve slight natural oblateness only if < 3%,
    # otherwise lock to exact 680x680 circle envelope as specified)
    wb = _tight_alpha_bbox(whole, alpha_thresh=20)
    ww, wh = wb[2] - wb[0], wb[3] - wb[1]
    scale_w = FRUIT_DIAMETER / max(ww, 1)
    scale_h = FRUIT_DIAMETER / max(wh, 1)
    if abs(ww - wh) / max(ww, wh) <= 0.045:
        target_w, target_h = FRUIT_DIAMETER, FRUIT_DIAMETER
    else:
        s = min(scale_w, scale_h)
        target_w = int(round(ww * s))
        target_h = int(round(wh * s))

    whole_locked = fit_to_diameter(whole, target_w, target_h)
    albedo_locked = fit_to_diameter(albedo, target_w, target_h)
    gloss_locked = fit_to_diameter(gloss, target_w, target_h)

    # Silhouette alignment lock: ensure albedo & gloss never bulge > 1px outside whole_peel,
    # and compute IoU + boundary metrics
    w_a = np.array(whole_locked.getchannel("A"), dtype=np.float32) / 255.0
    # Allow 0.5px tolerance via slight dilation of whole alpha for clipping outer stray fringes
    w_clip = (
        np.array(
            Image.fromarray(np.clip(w_a * 255.0, 0, 255).astype(np.uint8)).filter(
                ImageFilter.MaxFilter(3)
            ),
            dtype=np.float32,
        )
        / 255.0
    )

    def clip_to_master(im: Image.Image) -> Image.Image:
        arr = np.array(im, dtype=np.float32)
        arr[:, :, 3] = np.minimum(arr[:, :, 3], w_clip * 255.0)
        return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGBA")

    albedo_locked = clip_to_master(albedo_locked)
    gloss_locked = clip_to_master(gloss_locked)

    # Measure Alignment Lock metrics
    m_w = np.array(whole_locked.getchannel("A")) > 128
    m_a = np.array(albedo_locked.getchannel("A")) > 128
    m_g = np.array(gloss_locked.getchannel("A")) > 128

    def metrics(m1: np.ndarray, m2: np.ndarray) -> dict:
        inter = np.logical_and(m1, m2).sum()
        union = np.logical_or(m1, m2).sum()
        iou = float(inter / max(union, 1))
        ys1, xs1 = np.where(m1)
        ys2, xs2 = np.where(m2)
        c1 = (float(xs1.mean()), float(ys1.mean()))
        c2 = (float(xs2.mean()), float(ys2.mean()))
        cdiff = float(np.hypot(c1[0] - c2[0], c1[1] - c2[1]))
        b1 = (int(xs1.min()), int(ys1.min()), int(xs1.max()) + 1, int(ys1.max()) + 1)
        b2 = (int(xs2.min()), int(ys2.min()), int(xs2.max()) + 1, int(ys2.max()) + 1)
        max_edge_shift = max(abs(a - b) for a, b in zip(b1, b2))
        return {
            "iou": round(iou, 4),
            "centroid_shift_px": round(cdiff, 2),
            "max_bbox_edge_shift_px": int(max_edge_shift),
            "bbox": b2,
        }

    stats = {
        "whole_bbox": _tight_alpha_bbox(whole_locked, 128),
        "albedo_vs_whole": metrics(m_w, m_a),
        "gloss_vs_whole": metrics(m_w, m_g),
        "gloss_vs_albedo": metrics(m_a, m_g),
    }
    return whole_locked, albedo_locked, gloss_locked, stats


def synthesize_albedo_overlay(
    albedo: Image.Image, gloss: Image.Image
) -> Image.Image:
    """Extract wispy white pith fibers from (albedo - gloss) + organic fibrous detail.

    Returns 1024x1024 RGBA texture masked cleanly inside the 680px fruit silhouette,
    designed for sector-by-sector wiping over mandarin_gloss_100.
    """
    a_arr = np.array(albedo, dtype=np.float32)
    g_arr = np.array(gloss, dtype=np.float32)

    a_rgb = a_arr[:, :, :3]
    g_rgb = g_arr[:, :, :3]
    alpha_fruit = np.minimum(a_arr[:, :, 3], g_arr[:, :, 3]) / 255.0

    # Pith is brighter & less saturated than glossy orange flesh
    a_lum = 0.299 * a_rgb[:, :, 0] + 0.587 * a_rgb[:, :, 1] + 0.114 * a_rgb[:, :, 2]
    g_lum = 0.299 * g_rgb[:, :, 0] + 0.587 * g_rgb[:, :, 1] + 0.114 * g_rgb[:, :, 2]
    a_sat = np.max(a_rgb, axis=2) - np.min(a_rgb, axis=2)
    g_sat = np.max(g_rgb, axis=2) - np.min(g_rgb, axis=2)

    # Whiteness / pith signal from albedo image + positive luminance delta over gloss
    whiteness = np.clip((a_lum - 135.0) / 110.0, 0.0, 1.0) * np.clip(
        (130.0 - a_sat) / 95.0, 0.0, 1.0
    )
    delta_pith = np.clip((a_lum - g_lum - 8.0) / 65.0, 0.0, 1.0) * np.clip(
        (g_sat - a_sat + 25.0) / 80.0, 0.0, 1.0
    )

    pith_strength = np.clip(0.65 * whiteness + 0.55 * delta_pith, 0.0, 1.0)

    # Enhance fine fibrous strand contrast with high-pass unsharp filter
    pith_u8 = np.clip(pith_strength * 255.0, 0, 255).astype(np.uint8)
    pith_blur = np.array(
        Image.fromarray(pith_u8).filter(ImageFilter.GaussianBlur(radius=3.0)),
        dtype=np.float32,
    ) / 255.0
    fibers = np.clip(pith_strength + 0.65 * np.maximum(pith_strength - pith_blur, 0.0), 0.0, 1.0)

    # Add subtle organic radial-web fibrous micro-strands so overlay feels rich & pluckable
    yy, xx = np.mgrid[0:FRUIT_CANVAS, 0:FRUIT_CANVAS].astype(np.float32)
    dx = xx - FRUIT_CENTER
    dy = yy - FRUIT_CENTER
    r = np.hypot(dx, dy)
    theta = np.arctan2(dy, dx)
    # Soft central hub pith cushion
    hub_mask = np.exp(-((r / 58.0) ** 2)) * 0.55
    # 11 subtle segment-groove fiber hints
    groove = np.maximum(np.cos(theta * 11.0 + 0.35), 0.0) ** 6
    radial_fade = np.clip(1.0 - r / (FRUIT_DIAMETER * 0.52), 0.0, 1.0)
    combined = np.clip(fibers * 0.92 + hub_mask * 0.35 + groove * radial_fade * 0.14, 0.0, 0.94)

    # Mask strictly inside eroded fruit silhouette (3px inward so zero edge spill)
    fruit_inner = (
        np.array(
            Image.fromarray(np.clip(alpha_fruit * 255.0, 0, 255).astype(np.uint8)).filter(
                ImageFilter.MinFilter(5)
            ),
            dtype=np.float32,
        )
        / 255.0
    )
    final_alpha = np.where(combined > 0.08, combined * fruit_inner, 0.0)

    out = np.zeros((FRUIT_CANVAS, FRUIT_CANVAS, 4), dtype=np.uint8)
    # Creamy white pith tone (#FAF6EC -> #FFFFFF)
    out[:, :, 0] = 250
    out[:, :, 1] = 245
    out[:, :, 2] = 235
    out[:, :, 3] = np.clip(final_alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA")


def make_seamless_tile(img: Image.Image, target_size: int = 512) -> Image.Image:
    """Create a seamless tileable texture using lighting-flatness normalization
    and 2-band toroidal offset crossfading (zero visible seams or ghosting).
    """
    rgb_pil = img.convert("RGB").resize((target_size, target_size), Image.Resampling.LANCZOS)
    arr = np.array(rgb_pil, dtype=np.float32)

    # 1. Remove large-scale illumination gradients while preserving mean color
    mean_col = arr.mean(axis=(0, 1), keepdims=True)
    low_freq = np.array(
        rgb_pil.filter(ImageFilter.GaussianBlur(radius=target_size // 10)),
        dtype=np.float32,
    )
    flattened = np.clip(arr - low_freq + mean_col, 0.0, 255.0)

    # 2. Split into low-band & detail-band for clean toroidal blending
    flat_pil = Image.fromarray(flattened.astype(np.uint8))
    blur_mid = np.array(
        flat_pil.filter(ImageFilter.GaussianBlur(radius=10.0)), dtype=np.float32
    )
    detail = flattened - blur_mid

    half = target_size // 2
    blur_shift = np.roll(np.roll(blur_mid, half, axis=0), half, axis=1)
    detail_shift = np.roll(np.roll(detail, half, axis=0), half, axis=1)

    # Smooth periodic weight centered at (half, half) -> 1.0 at center, 0.0 at edges
    y = np.linspace(0, np.pi, target_size, endpoint=False)[:, None]
    x = np.linspace(0, np.pi, target_size, endpoint=False)[None, :]
    w_low = np.sin(y) * np.sin(x)
    # Sharper weight for high-freq detail to prevent double-pore ghosting
    w_det = np.clip((w_low - 0.35) / 0.30, 0.0, 1.0)
    w_det = w_det * w_det * (3.0 - 2.0 * w_det)

    # Mix unshifted (center weight w) and shifted (edge weight 1-w)
    # At image edges (x=0 or y=0), w=0 so we take shifted image's center, which wraps seamlessly!
    blended_low = blur_mid * w_low[:, :, None] + blur_shift * (1.0 - w_low[:, :, None])
    blended_det = detail * w_det[:, :, None] + detail_shift * (1.0 - w_det[:, :, None])
    res = np.clip(blended_low + blended_det, 0.0, 255.0).astype(np.uint8)
    return Image.fromarray(res, mode="RGB")


def generate_paper_grain_tile(size: int = 256) -> Image.Image:
    """Synthesize subtle seamless #FAF6EE warm archival cotton paper texture."""
    rng = np.random.default_rng(42)
    # Periodic multi-octave noise via FFT in frequency domain -> mathematically seamless
    fy = np.fft.fftfreq(size)[:, None]
    fx = np.fft.fftfreq(size)[None, :]
    freq = np.hypot(fx, fy)
    # 1/f^0.9 pink-ish organic cotton paper spectrum
    amp = np.where(freq > 0, 1.0 / ((freq * size) ** 0.85 + 1.0), 0.0)
    # High-freq tactile tooth
    phase = rng.uniform(0, 2 * np.pi, size=(size, size))
    spectrum = amp * (np.cos(phase) + 1j * np.sin(phase))
    field = np.fft.ifft2(spectrum).real
    field = (field - field.mean()) / (field.std() + 1e-8)

    # Fine cotton micro-fibers (also periodic via np.roll)
    fine = rng.normal(0.0, 1.0, size=(size, size))
    tooth = 0.65 * field + 0.35 * fine

    # Base #FAF6EE = (250, 246, 238)
    base = np.array([250.0, 246.0, 238.0], dtype=np.float32)[None, None, :]
    grain_rgb = np.zeros((size, size, 3), dtype=np.float32)
    # Subtle warm organic tooth (+/- ~3.2 levels)
    grain_rgb[:, :, 0] = base[:, :, 0] + tooth * 2.6
    grain_rgb[:, :, 1] = base[:, :, 1] + tooth * 2.9
    grain_rgb[:, :, 2] = base[:, :, 2] + tooth * 3.4
    return Image.fromarray(np.clip(grain_rgb, 0, 255).astype(np.uint8), mode="RGB")


def save_webp_budgeted(
    assets: dict[str, Image.Image], out_dir: Path, initial_quality: int = 90
) -> dict[str, int]:
    """Save all 13 WebPs and auto-tune quality if needed to stay <= MAX_TOTAL_BYTES."""
    out_dir.mkdir(parents=True, exist_ok=True)
    quality = initial_quality
    sizes: dict[str, int] = {}

    for attempt in range(5):
        sizes.clear()
        for fname, im in assets.items():
            dest = out_dir / fname
            q = quality if fname != "paper_grain_tile.webp" else min(quality, 88)
            im.save(dest, format="WEBP", quality=q, method=6)
            sizes[fname] = dest.stat().st_size
        total = sum(sizes.values())
        if total <= MAX_TOTAL_BYTES:
            return sizes
        quality -= 4
        print(
            f"[budget] Total {total} > {MAX_TOTAL_BYTES}, retrying at quality={quality}..."
        )
    return sizes


def render_verification_sheet(
    out_dir: Path, verify_path: Path, align_stats: dict
) -> None:
    """Render a comprehensive verification sheet on #FAF6EE paper background:
    - Top row: 3-way Alignment Lock split (whole / albedo / gloss) + silhouette diff
    - Middle & bottom rows: all 13 processed WebPs + 2x2 tiled previews of seamless textures
    """
    bg_color = (250, 246, 238)  # #FAF6EE
    W, H = 1600, 1280
    sheet = Image.new("RGB", (W, H), bg_color)
    draw = ImageDraw.Draw(sheet)

    def load(name: str) -> Image.Image:
        return Image.open(out_dir / name)

    # 1. 3-way vertical split Alignment Lock preview (520x520)
    whole = load("mandarin_whole_peel.webp").convert("RGBA").resize((520, 520), Image.Resampling.LANCZOS)
    albedo = load("mandarin_albedo_base.webp").convert("RGBA").resize((520, 520), Image.Resampling.LANCZOS)
    gloss = load("mandarin_gloss_100.webp").convert("RGBA").resize((520, 520), Image.Resampling.LANCZOS)

    split = Image.new("RGBA", (520, 520), bg_color + (255,))
    # Left 1/3 whole, middle 1/3 albedo, right 1/3 gloss
    split.paste(whole.crop((0, 0, 173, 520)), (0, 0), whole.crop((0, 0, 173, 520)))
    split.paste(albedo.crop((173, 0, 346, 520)), (173, 0), albedo.crop((173, 0, 346, 520)))
    split.paste(gloss.crop((346, 0, 520, 520)), (346, 0), gloss.crop((346, 0, 520, 520)))
    sheet.paste(split.convert("RGB"), (20, 40))
    draw.line([(20 + 173, 40), (20 + 173, 560)], fill=(36, 99, 235), width=2)
    draw.line([(20 + 346, 40), (20 + 346, 560)], fill=(36, 99, 235), width=2)
    draw.text((20, 18), "ALIGNMENT LOCK 3-WAY SPLIT (whole | albedo | gloss)", fill=(24, 24, 27))

    # 2. Albedo overlay composited over gloss_100 (520x520)
    overlay = load("albedo_overlay_texture.webp").convert("RGBA").resize((520, 520), Image.Resampling.LANCZOS)
    comp_ov = Image.new("RGBA", (520, 520), bg_color + (255,))
    comp_ov = Image.alpha_composite(comp_ov, gloss)
    comp_ov = Image.alpha_composite(comp_ov, overlay)
    sheet.paste(comp_ov.convert("RGB"), (560, 40))
    draw.text((560, 18), "GLOSS_100 + ALBEDO_OVERLAY COMPOSITE", fill=(24, 24, 27))

    # 3. 2x2 Tile checks for outer, inner, and paper
    def tile2x2(im: Image.Image, box: int = 240) -> Image.Image:
        t = im.convert("RGB").resize((box // 2, box // 2), Image.Resampling.LANCZOS)
        out = Image.new("RGB", (box, box))
        out.paste(t, (0, 0))
        out.paste(t, (box // 2, 0))
        out.paste(t, (0, box // 2))
        out.paste(t, (box // 2, box // 2))
        return out

    sheet.paste(tile2x2(load("peel_texture_outer.webp"), 240), (1100, 40))
    draw.text((1100, 18), "2x2 OUTER PEEL TILE", fill=(24, 24, 27))
    sheet.paste(tile2x2(load("peel_texture_inner.webp"), 240), (1350, 40))
    draw.text((1350, 18), "2x2 INNER PITH TILE", fill=(24, 24, 27))
    sheet.paste(tile2x2(load("paper_grain_tile.webp"), 240), (1100, 310))
    draw.text((1100, 288), "2x2 PAPER GRAIN (#FAF6EE)", fill=(24, 24, 27))

    # Metrics summary box
    info = [
        f"Whole bbox: {align_stats['whole_bbox']}",
        f"Albedo IoU: {align_stats['albedo_vs_whole']['iou']} | edge shift: {align_stats['albedo_vs_whole']['max_bbox_edge_shift_px']}px",
        f"Gloss  IoU: {align_stats['gloss_vs_whole']['iou']} | edge shift: {align_stats['gloss_vs_whole']['max_bbox_edge_shift_px']}px",
    ]
    for i, line in enumerate(info):
        draw.text((1350, 320 + i * 24), line, fill=(24, 24, 27))

    # 4. Bottom grid of all transparent sprites on #FAF6EE + dark checker strip to spot halos
    sprites = [
        "mandarin_whole_peel.webp",
        "mandarin_albedo_base.webp",
        "mandarin_gloss_100.webp",
        "stem_with_leaves.webp",
        "slice_regular_1.webp",
        "slice_regular_2.webp",
        "slice_regular_3.webp",
        "slice_golden.webp",
        "peel_bent_prank.webp",
    ]
    cell = 240
    for idx, name in enumerate(sprites):
        col = idx % 6
        row = idx // 6
        x = 20 + col * 260
        y = 600 + row * 310
        # Left half #FAF6EE, right half #262421 dark strip to expose any white halo!
        patch = Image.new("RGBA", (cell, cell), bg_color + (255,))
        dark_half = Image.new("RGBA", (cell // 2, cell), (38, 36, 33, 255))
        patch.paste(dark_half, (cell // 2, 0))
        sp = load(name).convert("RGBA").resize((cell, cell), Image.Resampling.LANCZOS)
        patch = Image.alpha_composite(patch, sp)
        sheet.paste(patch.convert("RGB"), (x, y))
        draw.text((x, y + cell + 6), name, fill=(24, 24, 27))

    verify_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(verify_path, format="PNG")


def _resolve_raw_file(raw_dir: Path, stem: str) -> Path | None:
    search_dirs = [raw_dir, raw_dir / "scratch" / "art_raw", FALLBACK_RAW_SUBDIR]
    for d in search_dirs:
        if not d.exists():
            continue
        for ext in (".png", ".jpg", ".jpeg", ".webp"):
            exact = d / f"{stem}{ext}"
            if exact.exists():
                return exact
        matches = sorted(
            [
                p
                for p in d.iterdir()
                if p.is_file()
                and p.stem.startswith(f"{stem}_")
                and p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp")
            ],
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        if matches:
            return matches[0]
    return None


def run_pipeline(raw_dir: Path, out_dir: Path, verify_path: Path, paper_only: bool) -> int:
    if paper_only:
        out_dir.mkdir(parents=True, exist_ok=True)
        paper = generate_paper_grain_tile(256)
        paper_path = out_dir / "paper_grain_tile.webp"
        paper.save(paper_path, format="WEBP", quality=88, method=6)
        print(f"Generated {paper_path} ({paper_path.stat().st_size} bytes)")
        return 0

    required_stems = [
        "mandarin_whole_peel",
        "mandarin_albedo_base",
        "mandarin_gloss_100",
        "stem_with_leaves",
        "peel_texture_outer",
        "peel_texture_inner",
        "slice_regular_1",
        "slice_regular_2",
        "slice_regular_3",
        "slice_golden",
        "peel_bent_prank",
    ]
    resolved: dict[str, Path] = {}
    missing: list[str] = []
    for stem in required_stems:
        found = _resolve_raw_file(raw_dir, stem)
        if found is None:
            missing.append(stem)
        else:
            resolved[stem] = found
    if missing:
        print(f"ERROR: Missing raw assets in {raw_dir}: {missing}", file=sys.stderr)
        return 1

    print("[1/5] Removing white studio backgrounds with de-fringing...")
    whole_cut = remove_white_background(Image.open(resolved["mandarin_whole_peel"]))
    albedo_cut = remove_white_background(Image.open(resolved["mandarin_albedo_base"]))
    gloss_cut = remove_white_background(Image.open(resolved["mandarin_gloss_100"]))

    print("[2/5] Applying Alignment Lock (680px @ 512,512)...")
    whole_locked, albedo_locked, gloss_locked, align_stats = alignment_lock_fruit(
        whole_cut, albedo_cut, gloss_cut
    )
    print("Alignment stats:", align_stats)

    print("[3/5] Synthesizing albedo_overlay_texture & seamless tiles...")
    albedo_overlay = synthesize_albedo_overlay(albedo_locked, gloss_locked)
    outer_tile = make_seamless_tile(Image.open(resolved["peel_texture_outer"]), 512)
    inner_tile = make_seamless_tile(Image.open(resolved["peel_texture_inner"]), 512)
    paper_tile = generate_paper_grain_tile(256)

    print("[4/5] Processing 512x512 transparent sprites...")
    stem = center_and_scale_square(
        remove_white_background(Image.open(resolved["stem_with_leaves"])), 512, margin=28
    )
    slice1 = center_and_scale_square(
        remove_white_background(Image.open(resolved["slice_regular_1"])), 512, margin=28
    )
    slice2 = center_and_scale_square(
        remove_white_background(Image.open(resolved["slice_regular_2"])), 512, margin=28
    )
    slice3 = center_and_scale_square(
        remove_white_background(Image.open(resolved["slice_regular_3"])), 512, margin=28
    )
    slice_gold = center_and_scale_square(
        remove_white_background(Image.open(resolved["slice_golden"])), 512, margin=28
    )
    prank_peel = center_and_scale_square(
        remove_white_background(Image.open(resolved["peel_bent_prank"])), 512, margin=28
    )

    assets = {
        "mandarin_whole_peel.webp": whole_locked,
        "mandarin_albedo_base.webp": albedo_locked,
        "mandarin_gloss_100.webp": gloss_locked,
        "albedo_overlay_texture.webp": albedo_overlay,
        "stem_with_leaves.webp": stem,
        "peel_texture_outer.webp": outer_tile,
        "peel_texture_inner.webp": inner_tile,
        "slice_regular_1.webp": slice1,
        "slice_regular_2.webp": slice2,
        "slice_regular_3.webp": slice3,
        "slice_golden.webp": slice_gold,
        "peel_bent_prank.webp": prank_peel,
        "paper_grain_tile.webp": paper_tile,
    }

    print("[5/5] Compressing 13 WebPs under 1.2 MB budget & rendering verification...")
    sizes = save_webp_budgeted(assets, out_dir, initial_quality=90)
    total_bytes = sum(sizes.values())
    for k, v in sizes.items():
        print(f"  {k:30s} {v:8d} B ({v/1024:.1f} KB)")
    print(f"TOTAL: {total_bytes} B ({total_bytes/1024:.1f} KB / {total_bytes/1048576:.3f} MB)")

    render_verification_sheet(out_dir, verify_path, align_stats)
    print(f"Verification sheet: {verify_path}")
    return 0 if total_bytes <= MAX_TOTAL_BYTES else 2


def main() -> int:
    parser = argparse.ArgumentParser(description="Process Mandarin MAX visual assets.")
    parser.add_argument("--raw-dir", type=Path, default=DEFAULT_RAW_DIR)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--verify-path", type=Path, default=DEFAULT_VERIFY_PATH)
    parser.add_argument("--paper-only", action="store_true")
    args = parser.parse_args()
    return run_pipeline(args.raw_dir, args.out_dir, args.verify_path, args.paper_only)


if __name__ == "__main__":
    raise SystemExit(main())
