#!/usr/bin/env python3
"""V3 Asset processing pipeline for Mandarin MAX (New Year Table + Seed Gacha).

Produces:
  - public/assets/bg_newyear_table.webp  (720x1280 RGB WebP, <= 220 KB)
  - public/assets/seed_common.webp       (256x256 RGBA WebP, <= 25 KB)
  - public/assets/seed_silver.webp       (256x256 RGBA WebP, <= 25 KB)
  - public/assets/seed_gold.webp         (256x256 RGBA WebP, <= 25 KB)
  - public/assets/seed_legendary.webp    (256x256 RGBA WebP, <= 25 KB)

Also renders a dark/cream split-background verification contact sheet PNG
and verifies the total byte budget across ALL public/assets/*.webp <= 1,228,800 B.

Dependencies: Python 3.12+, Pillow (WebP), numpy.
"""

from __future__ import annotations

import argparse
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps

DEFAULT_OUT_DIR = Path(r"C:\Users\Anna\.gemini\antigravity\scratch\manda\public\assets")
DEFAULT_VERIFY_PATH = Path(
    r"C:\Users\Anna\.gemini\antigravity\brain\b858b6cd-2cb9-4d99-9e3d-8e440a4e0d85\v3_assets_verify.png"
)

MAX_TOTAL_WEBP_BYTES = 1_228_800  # 1.2 MiB hard budget across ALL public/assets/*.webp
MAX_BG_BYTES = 220 * 1024         # 225,280 B
MAX_SEED_BYTES = 25 * 1024        # 25,600 B

BG_SIZE = (720, 1280)
SEED_SIZE = 256
SEED_MARGIN = 16


def _estimate_border_bg(rgb: np.ndarray) -> np.ndarray:
    """Estimate background RGB from outer 6px image border median."""
    h, w, _ = rgb.shape
    b = min(6, max(1, min(h, w) // 20))
    strips = np.concatenate(
        [
            rgb[:b, :, :].reshape(-1, 3),
            rgb[h - b :, :, :].reshape(-1, 3),
            rgb[:, :b, :].reshape(-1, 3),
            rgb[:, w - b :, :].reshape(-1, 3),
        ],
        axis=0,
    )
    return np.median(strips, axis=0).astype(np.float32)


def _keep_largest_component(mask: np.ndarray) -> np.ndarray:
    """Keep the largest 8-connected True component in a boolean mask."""
    h, w = mask.shape
    scale = 2 if max(h, w) >= 512 else 1
    small = (
        np.array(
            Image.fromarray((mask.astype(np.uint8) * 255)).resize(
                (max(1, w // scale), max(1, h // scale)), Image.Resampling.NEAREST
            )
        )
        > 127
    )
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


def remove_seed_background(
    img: Image.Image,
    dist_thresh: float = 30.0,
    sat_thresh: float = 30.0,
    feather_radius: float = 0.75,
) -> Image.Image:
    """Remove solid studio background via border flood-fill, slight morphological
    erosion, and aggressive color decontamination so ZERO white fringe remains
    on either dark charcoal or cream ivory backgrounds.
    """
    rgba = img.convert("RGBA")
    arr = np.array(rgba, dtype=np.float32)
    rgb = arr[:, :, :3]
    h, w, _ = rgb.shape

    bg_rgb = _estimate_border_bg(rgb)
    bg_lum = float(0.299 * bg_rgb[0] + 0.587 * bg_rgb[1] + 0.114 * bg_rgb[2])

    diff = rgb - bg_rgb[None, None, :]
    color_dist = np.sqrt(np.sum(diff * diff, axis=2))
    max_c = np.max(rgb, axis=2)
    min_c = np.min(rgb, axis=2)
    sat = max_c - min_c
    lum = 0.299 * rgb[:, :, 0] + 0.587 * rgb[:, :, 1] + 0.114 * rgb[:, :, 2]

    lum_floor = max(185.0, bg_lum - 55.0) if bg_lum > 200.0 else max(0.0, bg_lum - 40.0)
    bg_cand = (color_dist < dist_thresh) & (sat < sat_thresh) & (lum >= lum_floor)
    if bg_lum > 200.0:
        bg_cand |= (color_dist < dist_thresh * 1.55) & (sat < 16.0) & (lum > 224.0)

    ext_bg = _floodfill_border(bg_cand)

    fg_solid = ~ext_bg
    fg_solid = _keep_largest_component(fg_solid)
    ext_bg = ~fg_solid

    # Morphological cleanup: slightly expand exterior bg by 1px (erode fg by 1px at source res)
    # to eliminate outer anti-aliased white studio bleed before feathering.
    ext_u8 = ext_bg.astype(np.uint8) * 255
    ext_erode_fg = np.array(Image.fromarray(ext_u8).filter(ImageFilter.MaxFilter(3))) > 127
    ext_inner = ext_bg
    ext_dilated = np.array(Image.fromarray(ext_u8).filter(ImageFilter.MaxFilter(5))) > 127
    transition = ext_dilated & (~ext_inner)

    alpha = np.where(ext_erode_fg, 0.0, 1.0).astype(np.float32)

    d_norm = np.clip((color_dist - 14.0) / 38.0, 0.0, 1.0)
    soft_alpha = d_norm * d_norm * (3.0 - 2.0 * d_norm)
    if bg_lum > 200.0:
        soft_alpha = np.where((lum > 236.0) & (sat < 14.0), soft_alpha * 0.15, soft_alpha)
    alpha = np.where(
        transition & (~ext_erode_fg),
        np.maximum(soft_alpha, 0.40),
        alpha,
    )

    alpha_blur = (
        np.array(
            Image.fromarray(np.clip(alpha * 255.0, 0, 255).astype(np.uint8)).filter(
                ImageFilter.GaussianBlur(radius=feather_radius)
            ),
            dtype=np.float32,
        )
        / 255.0
    )
    alpha = np.where(ext_erode_fg, 0.0, np.where(transition, alpha_blur, alpha))
    alpha = np.where(alpha < 0.04, 0.0, alpha)

    # --- Aggressive inward RGB decontamination + bleed ---
    # Sample purely from confident interior pixels (alpha >= 0.92)
    opaque_w = np.clip((alpha - 0.88) / 0.12, 0.0, 1.0) ** 2
    weighted_rgb = rgb * opaque_w[:, :, None]
    w_pil = Image.fromarray(np.clip(opaque_w * 255.0, 0, 255).astype(np.uint8))
    w_blur = np.array(w_pil.filter(ImageFilter.GaussianBlur(radius=6.0)), dtype=np.float32) / 255.0

    est_rgb = np.zeros_like(rgb)
    for c in range(3):
        c_pil = Image.fromarray(np.clip(weighted_rgb[:, :, c], 0, 255).astype(np.uint8))
        c_blur = np.array(c_pil.filter(ImageFilter.GaussianBlur(radius=6.0)), dtype=np.float32)
        est_rgb[:, :, c] = np.where(w_blur > 1e-4, c_blur / np.maximum(w_blur, 1e-4), rgb[:, :, c])

    a_safe = np.maximum(alpha, 0.22)[:, :, None]
    unmixed = np.clip(
        (rgb - (1.0 - alpha[:, :, None]) * bg_rgb[None, None, :]) / a_safe, 0.0, 255.0
    )
    defringed_edge = 0.25 * unmixed + 0.75 * est_rgb

    fringe_mask = (alpha > 0.0) & (alpha < 0.98)
    out_rgb = np.where(fringe_mask[:, :, None], defringed_edge, rgb)
    # Bleed foreground RGB into alpha==0 pixels so Lanczos downscale never pulls white in
    out_rgb = np.where((alpha == 0.0)[:, :, None], est_rgb, out_rgb)

    out = np.zeros((h, w, 4), dtype=np.uint8)
    out[:, :, :3] = np.clip(out_rgb, 0, 255).astype(np.uint8)
    out[:, :, 3] = np.clip(alpha * 255.0, 0, 255).astype(np.uint8)
    return Image.fromarray(out, mode="RGBA")


def _tight_alpha_bbox(img: Image.Image, alpha_thresh: int = 20) -> tuple[int, int, int, int]:
    arr = np.array(img.getchannel("A"))
    ys, xs = np.where(arr >= alpha_thresh)
    if len(xs) == 0:
        return (0, 0, img.width, img.height)
    return (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)


def center_and_scale_seed(
    img: Image.Image, target_size: int = SEED_SIZE, margin: int = SEED_MARGIN
) -> Image.Image:
    """Crop tightly to seed alpha bbox, resize RGB & Alpha cleanly, and center in 256x256."""
    bbox = _tight_alpha_bbox(img, alpha_thresh=20)
    crop = img.crop(bbox)
    cw, ch = crop.size
    avail = target_size - 2 * margin
    scale = min(avail / max(cw, 1), avail / max(ch, 1))
    nw = max(1, int(round(cw * scale)))
    nh = max(1, int(round(ch * scale)))

    # Resize RGB and Alpha channels cleanly (RGB already bled into alpha==0!)
    rgb_resized = crop.convert("RGB").resize((nw, nh), Image.Resampling.LANCZOS)
    a_resized = crop.getchannel("A").resize((nw, nh), Image.Resampling.LANCZOS)

    # Final micro-cleanup on 256x256 alpha + bleed into transparent pixels
    a_arr = np.array(a_resized, dtype=np.float32) / 255.0
    a_arr = np.where(a_arr < 0.04, 0.0, a_arr)

    rgb_arr = np.array(rgb_resized, dtype=np.float32)
    opaque_w = np.clip((a_arr - 0.80) / 0.20, 0.0, 1.0)
    w_blur = (
        np.array(
            Image.fromarray((opaque_w * 255.0).astype(np.uint8)).filter(
                ImageFilter.GaussianBlur(radius=2.5)
            ),
            dtype=np.float32,
        )
        / 255.0
    )
    bleed_rgb = np.zeros_like(rgb_arr)
    for c in range(3):
        c_pil = Image.fromarray(np.clip(rgb_arr[:, :, c] * opaque_w, 0, 255).astype(np.uint8))
        c_blur = np.array(c_pil.filter(ImageFilter.GaussianBlur(radius=2.5)), dtype=np.float32)
        bleed_rgb[:, :, c] = np.where(
            w_blur > 1e-4, c_blur / np.maximum(w_blur, 1e-4), rgb_arr[:, :, c]
        )
    rgb_arr = np.where((a_arr < 0.70)[:, :, None], bleed_rgb, rgb_arr)

    fg_rgba = np.zeros((nh, nw, 4), dtype=np.uint8)
    fg_rgba[:, :, :3] = np.clip(rgb_arr, 0, 255).astype(np.uint8)
    fg_rgba[:, :, 3] = np.clip(a_arr * 255.0, 0, 255).astype(np.uint8)
    fg_img = Image.fromarray(fg_rgba, mode="RGBA")

    canvas = Image.new("RGBA", (target_size, target_size), (0, 0, 0, 0))
    ox = (target_size - nw) // 2
    oy = (target_size - nh) // 2
    canvas.paste(fg_img, (ox, oy), fg_img)
    return canvas


def process_backdrop(src_path: Path) -> tuple[Image.Image, dict]:
    """Fit backdrop cleanly to exact 720x1280 RGB and analyze center 70% luminance."""
    src = Image.open(src_path).convert("RGB")
    fitted = ImageOps.fit(src, BG_SIZE, method=Image.Resampling.LANCZOS, centering=(0.5, 0.5))

    arr = np.array(fitted, dtype=np.float32)
    h, w, _ = arr.shape
    x0, x1 = int(w * 0.15), int(w * 0.85)
    y0, y1 = int(h * 0.15), int(h * 0.85)
    center = arr[y0:y1, x0:x1]
    lum = 0.299 * center[:, :, 0] + 0.587 * center[:, :, 1] + 0.114 * center[:, :, 2]

    # Relative WCAG luminance for contrast against #18181B (L_ink ~ 0.0085)
    c_lin = center / 255.0
    c_lin = np.where(c_lin <= 0.03928, c_lin / 12.92, ((c_lin + 0.055) / 1.055) ** 2.4)
    rel_lum = 0.2126 * c_lin[:, :, 0] + 0.7152 * c_lin[:, :, 1] + 0.0722 * c_lin[:, :, 2]
    ink = np.array([24.0, 24.0, 27.0]) / 255.0
    ink_lin = np.where(ink <= 0.03928, ink / 12.92, ((ink + 0.055) / 1.055) ** 2.4)
    l_ink = float(0.2126 * ink_lin[0] + 0.7152 * ink_lin[1] + 0.0722 * ink_lin[2])
    mean_rel_lum = float(rel_lum.mean())
    contrast_vs_ink = (mean_rel_lum + 0.05) / (l_ink + 0.05)

    stats = {
        "center_mean_lum_255": round(float(lum.mean()), 1),
        "center_median_lum_255": round(float(np.median(lum)), 1),
        "center_p10_lum_255": round(float(np.percentile(lum, 10)), 1),
        "center_p90_lum_255": round(float(np.percentile(lum, 90)), 1),
        "center_std_lum": round(float(lum.std()), 1),
        "contrast_vs_18181B": round(contrast_vs_ink, 2),
    }
    return fitted, stats


def save_webp_under_cap(
    img: Image.Image,
    dest: Path,
    max_bytes: int,
    qualities: list[int],
) -> tuple[int, int]:
    """Save WebP tuning quality downward until size <= max_bytes."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    last_q = qualities[-1]
    last_size = 0
    for q in qualities:
        img.save(dest, format="WEBP", quality=q, method=6)
        size = dest.stat().st_size
        last_q = q
        last_size = size
        if size <= max_bytes:
            return size, q
    return last_size, last_q


def render_v3_verification_sheet(
    out_dir: Path,
    verify_path: Path,
    bg_stats: dict,
    sizes: dict[str, int],
    total_all_webp: int,
) -> None:
    """Render dark/cream split-background verification contact sheet PNG."""
    cream = (250, 246, 238)  # #FAF6EE
    dark = (30, 29, 27)      # #1E1D1B charcoal
    ink = (24, 24, 27)

    W, H = 1480, 920
    sheet = Image.new("RGB", (W, H), (242, 238, 229))
    draw = ImageDraw.Draw(sheet)

    # Left: bg_newyear_table.webp preview (420x747) + center 70% dashed/guide rectangle
    bg_im = Image.open(out_dir / "bg_newyear_table.webp").convert("RGB")
    pw, ph = 420, int(round(420 * 1280 / 720))  # 420 x 747
    bg_prev = bg_im.resize((pw, ph), Image.Resampling.LANCZOS)
    bx, by = 28, 52
    sheet.paste(bg_prev, (bx, by))
    # Draw center 70% box guide
    cx0, cy0 = bx + int(pw * 0.15), by + int(ph * 0.15)
    cx1, cy1 = bx + int(pw * 0.85), by + int(ph * 0.85)
    draw.rectangle([cx0, cy0, cx1, cy1], outline=(36, 99, 235), width=2)
    draw.text((bx, 24), f"bg_newyear_table.webp (720x1280, {sizes['bg_newyear_table.webp']/1024:.1f} KB)", fill=ink)
    draw.text(
        (bx, by + ph + 12),
        (
            f"Center 70% Lum mean={bg_stats['center_mean_lum_255']} "
            f"p10={bg_stats['center_p10_lum_255']} p90={bg_stats['center_p90_lum_255']} "
            f"contrast={bg_stats['contrast_vs_18181B']}:1"
        ),
        fill=ink,
    )

    # Right: 4 seeds on 3 test backgrounds each (Split Dark|Cream, Pure Dark, Pure Cream)
    seed_names = [
        "seed_common.webp",
        "seed_silver.webp",
        "seed_gold.webp",
        "seed_legendary.webp",
    ]
    gx0 = 490
    draw.text(
        (gx0, 24),
        "256x256 SEED CUTOUTS — Split (#1E1D1B | #FAF6EE) / Pure Dark / Pure Cream",
        fill=ink,
    )

    tile = 180
    for r_idx, sname in enumerate(seed_names):
        y = 56 + r_idx * 206
        sp = Image.open(out_dir / sname).convert("RGBA").resize((tile, tile), Image.Resampling.LANCZOS)

        # 1) Split tile (left dark charcoal, right cream ivory)
        split_bg = Image.new("RGBA", (tile, tile), cream + (255,))
        split_bg.paste(Image.new("RGBA", (tile // 2, tile), dark + (255,)), (0, 0))
        comp_split = Image.alpha_composite(split_bg, sp).convert("RGB")
        sheet.paste(comp_split, (gx0, y))

        # 2) Full dark tile
        comp_dark = Image.alpha_composite(
            Image.new("RGBA", (tile, tile), dark + (255,)), sp
        ).convert("RGB")
        sheet.paste(comp_dark, (gx0 + tile + 16, y))

        # 3) Full cream tile
        comp_cream = Image.alpha_composite(
            Image.new("RGBA", (tile, tile), cream + (255,)), sp
        ).convert("RGB")
        sheet.paste(comp_cream, (gx0 + 2 * (tile + 16), y))

        # Label + byte size
        kb = sizes[sname] / 1024.0
        draw.text((gx0 + 3 * (tile + 16) + 8, y + 60), sname, fill=ink)
        draw.text((gx0 + 3 * (tile + 16) + 8, y + 82), f"{sizes[sname]} B ({kb:.1f} KB)", fill=ink)
        draw.text((gx0 + 3 * (tile + 16) + 8, y + 104), "cap <= 25.0 KB", fill=(31, 110, 67))

    # Footer total budget summary
    budget_ok = total_all_webp <= MAX_TOTAL_WEBP_BYTES
    status_str = "PASS" if budget_ok else "OVER BUDGET"
    draw.text(
        (28, H - 36),
        f"ALL public/assets/*.webp TOTAL: {total_all_webp:,} B ({total_all_webp/1024:.1f} KB / {MAX_TOTAL_WEBP_BYTES:,} B max) [{status_str}]",
        fill=(31, 110, 67) if budget_ok else (200, 30, 30),
    )

    verify_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(verify_path, format="PNG")


def main() -> int:
    parser = argparse.ArgumentParser(description="Process V3 Mandarin MAX visual assets.")
    parser.add_argument("--bg", type=Path, required=True, help="Raw New Year table backdrop image")
    parser.add_argument("--seed-common", type=Path, required=True, help="Raw common seed image")
    parser.add_argument("--seed-silver", type=Path, required=True, help="Raw silver seed image")
    parser.add_argument("--seed-gold", type=Path, required=True, help="Raw gold seed image")
    parser.add_argument("--seed-legendary", type=Path, required=True, help="Raw legendary seed image")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--verify-path", type=Path, default=DEFAULT_VERIFY_PATH)
    args = parser.parse_args()

    inputs = {
        "bg": args.bg,
        "seed_common": args.seed_common,
        "seed_silver": args.seed_silver,
        "seed_gold": args.seed_gold,
        "seed_legendary": args.seed_legendary,
    }
    missing = [f"{k}={p}" for k, p in inputs.items() if not p.exists()]
    if missing:
        print(f"ERROR: Missing input files: {missing}", file=sys.stderr)
        return 1

    sizes: dict[str, int] = {}

    print("[1/3] Processing bg_newyear_table.webp (720x1280, <= 220 KB)...")
    bg_img, bg_stats = process_backdrop(args.bg)
    bg_dest = args.out_dir / "bg_newyear_table.webp"
    bg_bytes, bg_q = save_webp_under_cap(
        bg_img, bg_dest, MAX_BG_BYTES, [84, 82, 80, 78, 76, 74, 70, 66]
    )
    sizes["bg_newyear_table.webp"] = bg_bytes
    print(
        f"  bg_newyear_table.webp: {bg_bytes} B ({bg_bytes/1024:.1f} KB) @ q={bg_q} | {bg_stats}"
    )

    print("[2/3] Processing 4 seed RGBA cutouts (256x256, <= 25 KB each)...")
    seed_map = {
        "seed_common.webp": args.seed_common,
        "seed_silver.webp": args.seed_silver,
        "seed_gold.webp": args.seed_gold,
        "seed_legendary.webp": args.seed_legendary,
    }
    for fname, src_path in seed_map.items():
        cut = remove_seed_background(Image.open(src_path))
        centered = center_and_scale_seed(cut, target_size=SEED_SIZE, margin=SEED_MARGIN)
        dest = args.out_dir / fname
        s_bytes, s_q = save_webp_under_cap(
            centered, dest, MAX_SEED_BYTES, [88, 84, 80, 76, 72, 68, 62]
        )
        sizes[fname] = s_bytes
        print(f"  {fname:24s} {s_bytes:6d} B ({s_bytes/1024:.1f} KB) @ q={s_q}")

    all_webp = sorted(args.out_dir.glob("*.webp"))
    total_all_webp = sum(p.stat().st_size for p in all_webp)

    print("[3/3] Rendering verification sheet & checking total WebP budget...")
    render_v3_verification_sheet(
        args.out_dir, args.verify_path, bg_stats, sizes, total_all_webp
    )
    print(f"  Verification sheet: {args.verify_path}")
    print(
        f"  ALL public/assets/*.webp ({len(all_webp)} files): "
        f"{total_all_webp} B ({total_all_webp/1024:.1f} KB / {MAX_TOTAL_WEBP_BYTES} B max)"
    )

    if bg_bytes > MAX_BG_BYTES:
        print(f"ERROR: bg_newyear_table.webp exceeds 220 KB ({bg_bytes} B)", file=sys.stderr)
        return 2
    for fname in seed_map:
        if sizes[fname] > MAX_SEED_BYTES:
            print(f"ERROR: {fname} exceeds 25 KB ({sizes[fname]} B)", file=sys.stderr)
            return 2
    if total_all_webp > MAX_TOTAL_WEBP_BYTES:
        print(f"ERROR: Total WebP size {total_all_webp} B > {MAX_TOTAL_WEBP_BYTES} B", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
