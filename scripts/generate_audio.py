#!/usr/bin/env python3
"""Synthesize 12 organic tactile ASMR 16-bit mono WAV files for Mandarin MAX."""

from __future__ import annotations

import os
import wave
import numpy as np

SAMPLE_RATE = 22050
OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public", "audio")


def _fft_bandpass(x: np.ndarray, low_hz: float, high_hz: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Zero-phase FFT bandpass filter with smooth cosine roll-off."""
    n = len(x)
    freqs = np.fft.rfftfreq(n, 1.0 / sr)
    spec = np.fft.rfft(x)

    # Smooth transition bands
    bw_low = max(20.0, low_hz * 0.25)
    bw_high = max(50.0, high_hz * 0.15)

    mask = np.ones_like(freqs)
    if low_hz > 0:
        low_edge = low_hz - bw_low
        t = np.clip((freqs - low_edge) / max(1e-6, bw_low), 0.0, 1.0)
        mask *= 0.5 * (1.0 - np.cos(np.pi * t))
    if high_hz < sr * 0.5:
        high_edge = high_hz + bw_high
        t = np.clip((high_edge - freqs) / max(1e-6, bw_high), 0.0, 1.0)
        mask *= 0.5 * (1.0 - np.cos(np.pi * t))

    return np.fft.irfft(spec * mask, n=n)


def _fft_lowpass(x: np.ndarray, cutoff_hz: float, rolloff_hz: float = 1600.0, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Zero-phase FFT low-pass filter with smooth cosine roll-off for speaker warmth."""
    n = len(x)
    freqs = np.fft.rfftfreq(n, 1.0 / sr)
    spec = np.fft.rfft(x)

    t = np.clip((freqs - cutoff_hz) / max(1.0, rolloff_hz), 0.0, 1.0)
    mask = 0.5 * (1.0 + np.cos(np.pi * t))
    return np.fft.irfft(spec * mask, n=n)


def _pink_weighted_noise(rng: np.random.Generator, n: int, slope: float = 0.72, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Generate warm organic pink/brown-weighted noise via smooth spectral tilt."""
    freqs = np.fft.rfftfreq(n, 1.0 / sr)
    spec = np.fft.rfft(rng.standard_normal(n))
    tilt = 1.0 / np.power(np.maximum(freqs, 60.0), slope)
    tilt[0] = 0.0
    out = np.fft.irfft(spec * tilt, n=n)
    std = float(np.std(out))
    return out / std if std > 1e-9 else out


def _apply_fades(x: np.ndarray, fade_in_s: float = 0.004, fade_out_s: float = 0.012, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Apply smooth raised-cosine fades at both ends to guarantee zero-crossing and no clicks."""
    out = x.copy()
    n_in = min(len(out) // 3, int(round(fade_in_s * sr)))
    n_out = min(len(out) // 2, int(round(fade_out_s * sr)))
    if n_in > 0:
        out[:n_in] *= 0.5 * (1.0 - np.cos(np.pi * np.linspace(0.0, 1.0, n_in)))
    if n_out > 0:
        out[-n_out:] *= 0.5 * (1.0 + np.cos(np.pi * np.linspace(0.0, 1.0, n_out)))
    return out


def _soft_clip(x: np.ndarray, drive: float = 1.0) -> np.ndarray:
    return np.tanh(x * drive) / np.tanh(drive) if drive != 0 else x


def _save_wav(filename: str, samples: np.ndarray, peak: float = 0.88, sr: int = SAMPLE_RATE) -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    max_abs = float(np.max(np.abs(samples))) if len(samples) else 0.0
    if max_abs > 1e-9:
        samples = samples * (peak / max_abs)
    pcm = np.clip(np.round(samples * 32767.0), -32768, 32767).astype(np.int16)
    path = os.path.join(OUT_DIR, filename)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    return os.path.getsize(path)


def gen_squish_soft(rng: np.random.Generator) -> np.ndarray:
    """0.16s: warm, plush, soft low-mid citrus squeeze."""
    dur = 0.16
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Warm low-mid thump sweeping 142 -> 58 Hz
    f_sweep = 58.0 + 84.0 * np.exp(-t / 0.048)
    phase = 2.0 * np.pi * np.cumsum(f_sweep) / SAMPLE_RATE
    thump = np.sin(phase) * np.exp(-t / 0.058)

    # Gentle membrane creak (bandpassed organic noise + subtle wobble)
    noise = _pink_weighted_noise(rng, n, slope=0.65)
    creak = _fft_bandpass(noise, 220.0, 580.0)
    creak *= (0.65 + 0.35 * np.sin(2.0 * np.pi * 24.0 * t)) * np.exp(-t / 0.072)

    mix = 0.78 * thump + 0.32 * creak
    mix = _fft_lowpass(mix, 3600.0, rolloff_hz=1400.0)
    return _apply_fades(_soft_clip(mix, 1.25), fade_in_s=0.009, fade_out_s=0.024)


def gen_stem_snap(rng: np.random.Generator) -> np.ndarray:
    """0.20s: crisp woody snap impulse + brief leaf rustle."""
    dur = 0.20
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Woody snap modes
    snap_env = np.exp(-t / 0.012)
    wood = (
        0.65 * np.sin(2.0 * np.pi * 920.0 * t)
        + 0.45 * np.sin(2.0 * np.pi * 1840.0 * t + 0.4)
        + 0.30 * np.sin(2.0 * np.pi * 3100.0 * t)
    ) * snap_env

    # Short woody crack impulse
    crack_noise = _fft_bandpass(rng.standard_normal(n), 800.0, 4200.0) * np.exp(-t / 0.009)

    # Brief leaf rustle tail
    rustle_t = np.maximum(0.0, t - 0.012)
    rustle_env = np.where(t >= 0.012, np.exp(-rustle_t / 0.055), 0.0)
    rustle = _fft_bandpass(rng.standard_normal(n), 2400.0, 6800.0) * rustle_env

    mix = 0.70 * wood + 0.65 * crack_noise + 0.38 * rustle
    return _apply_fades(_soft_clip(mix, 1.4), fade_in_s=0.002, fade_out_s=0.025)


def _norm_rms(x: np.ndarray) -> np.ndarray:
    rms = float(np.sqrt(np.mean(x * x)))
    return x / rms if rms > 1e-9 else x


def gen_peel_rip_loop(rng: np.random.Generator) -> np.ndarray:
    """0.95s: seamless equal-power cross-faded velvety damp citrus-rind tear loop (ZERO sine clicks)."""
    dur = 0.95
    xfade_s = 0.14
    n_out = int(round(dur * SAMPLE_RATE))
    n_xfade = int(round(xfade_s * SAMPLE_RATE))
    n_total = n_out + n_xfade
    t = np.linspace(0.0, n_total / SAMPLE_RATE, n_total, endpoint=False)

    # Rich warm fibrous body (pink/brown-weighted noise bandpassed 320-2100 Hz)
    bed_body = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n_total, slope=0.80), 320.0, 2100.0))

    # Gentle airy zest rustle (2200-4400 Hz) at -14 dB relative to warm body
    bed_zest = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n_total, slope=0.45), 2200.0, 4400.0))
    zest_scale = 10.0 ** (-14.0 / 20.0)  # ~0.1995

    # Slow organic amplitude ripple (2-3 Hz)
    mod = 0.72 + 0.16 * np.sin(2.0 * np.pi * 2.15 * t) + 0.11 * np.sin(2.0 * np.pi * 2.85 * t + 1.1)
    sig = (bed_body + zest_scale * bed_zest) * mod

    # Only 5-6 soft, muted damp membrane fiber pulls (12-18ms soft-attack 480-1400 Hz noise swells, NO sine waves)
    pull_positions = np.array([0.16, 0.31, 0.45, 0.60, 0.75, 0.88]) + rng.uniform(-0.012, 0.012, 6)
    for pos in pull_positions:
        idx = int(pos * SAMPLE_RATE)
        pull_dur = rng.uniform(0.012, 0.018)
        pull_len = int(round(pull_dur * SAMPLE_RATE))
        if 0 <= idx and idx + pull_len < n_total and pull_len > 16:
            u = np.linspace(0.0, 1.0, pull_len, endpoint=False)
            # Soft-attack asymmetric swell with zero sharp transient
            env = np.power(np.sin(np.pi * np.power(u, 0.72)), 1.6)
            pad_noise = _pink_weighted_noise(rng, pull_len * 3, slope=0.65)
            filtered = _norm_rms(_fft_bandpass(pad_noise, 480.0, 1400.0))[pull_len : pull_len * 2]
            amp = rng.uniform(0.32, 0.46)
            sig[idx : idx + pull_len] += amp * filtered * env

    # Equal-power crossfade tail into head for seamless loop
    out = sig[:n_out].copy()
    theta = np.linspace(0.0, np.pi * 0.5, n_xfade)
    fade_in = np.sin(theta)
    fade_out = np.cos(theta)
    out[:n_xfade] = out[:n_xfade] * fade_in + sig[n_out : n_out + n_xfade] * fade_out

    # Plush speaker warmth: soft saturation + gentle low-pass warmth rolloff above 4600 Hz
    out = _soft_clip(out, 1.08)
    return _fft_lowpass(out, cutoff_hz=4600.0, rolloff_hz=1600.0)


def gen_peel_break(rng: np.random.Generator) -> np.ndarray:
    """0.20s: warm, crisp, satisfying damp rind tear-off (low-mid fibrous pull + soft spongy release)."""
    dur = 0.20
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Short low-mid fibrous pull (300-1600 Hz) with soft attack (no buzzer sweep)
    pull_attack = 0.5 * (1.0 - np.cos(np.pi * np.clip(t / 0.008, 0.0, 1.0)))
    pull_env = pull_attack * np.exp(-np.maximum(0.0, t - 0.008) / 0.036)
    fibrous_pull = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n, slope=0.72), 300.0, 1600.0)) * pull_env

    # Soft spongy rind release body (damped low-mid cushion + gentle air release)
    sponge_noise = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n, slope=0.88), 120.0, 420.0))
    sponge_env = pull_attack * np.exp(-np.maximum(0.0, t - 0.006) / 0.032)

    f_cushion = 56.0 + 38.0 * np.exp(-t / 0.024)
    cushion_phase = 2.0 * np.pi * np.cumsum(f_cushion) / SAMPLE_RATE
    cushion = np.sin(cushion_phase) * pull_attack * np.exp(-np.maximum(0.0, t - 0.006) / 0.026)

    release_air = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n, slope=0.45), 1600.0, 3400.0))
    release_env = np.where(t >= 0.008, np.exp(-np.maximum(0.0, t - 0.012) / 0.044), 0.0)

    mix = 0.72 * fibrous_pull + 0.42 * sponge_noise * sponge_env + 0.26 * cushion + 0.20 * release_air * release_env
    mix = _fft_lowpass(_soft_clip(mix, 1.15), cutoff_hz=4600.0, rolloff_hz=1800.0)
    return _apply_fades(mix, fade_in_s=0.005, fade_out_s=0.028)


def gen_oil_spray(rng: np.random.Generator) -> np.ndarray:
    """0.24s: crisp, realistic airy citrus mist burst (1800-7200 Hz, gentle 10ms attack, velvety tail)."""
    dur = 0.24
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Gentle 10ms raised-cosine attack, brief mist bloom, velvety tail
    attack = 0.5 * (1.0 - np.cos(np.pi * np.clip(t / 0.010, 0.0, 1.0)))
    decay = np.exp(-np.maximum(0.0, t - 0.015) / 0.062)
    env = attack * decay

    mist_airy = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n, slope=0.35), 1800.0, 7200.0))
    mist_warm = _norm_rms(_fft_bandpass(_pink_weighted_noise(rng, n, slope=0.55), 1100.0, 2400.0)) * np.exp(-t / 0.036)
    mix = (0.86 * mist_airy + 0.24 * mist_warm) * env
    mix = _fft_lowpass(_soft_clip(mix, 1.10), cutoff_hz=7200.0, rolloff_hz=1800.0)
    return _apply_fades(mix, fade_in_s=0.004, fade_out_s=0.034)


def gen_pluck(variant: int, rng: np.random.Generator) -> np.ndarray:
    """0.12s: subtle distinct elastic pith micro-pop."""
    dur = 0.12
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    configs = [
        (310.0, 560.0, 0.016, 1800.0),
        (380.0, 660.0, 0.014, 2200.0),
        (265.0, 490.0, 0.018, 1550.0),
        (420.0, 710.0, 0.013, 2500.0),
    ]
    f_base, f_peak, tau, snap_f = configs[variant]

    # Elastic upward-then-downward pith pitch contour
    f_curve = f_base + (f_peak - f_base) * (t / 0.008) * np.exp(1.0 - t / 0.008)
    phase = 2.0 * np.pi * np.cumsum(f_curve) / SAMPLE_RATE
    body = np.sin(phase) * np.exp(-t / tau)

    # Tiny crisp snap transient
    snap = np.sin(2.0 * np.pi * snap_f * t) * np.exp(-t / 0.004)
    pith_noise = _fft_bandpass(rng.standard_normal(n), 1100.0, 3400.0) * np.exp(-t / 0.007)

    mix = 0.78 * body + 0.25 * snap + 0.22 * pith_noise
    return _apply_fades(_soft_clip(mix, 1.25), fade_in_s=0.002, fade_out_s=0.015)


def gen_gloss_ding() -> np.ndarray:
    """0.45s: pure crystalline glassy chime chord."""
    dur = 0.45
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Crystalline major-7th glassy chord (C6, E6, G6, B6) + shimmer overtone
    partials = [
        (1046.50, 0.45, 0.16),
        (1318.51, 0.35, 0.14),
        (1567.98, 0.32, 0.13),
        (1975.53, 0.24, 0.11),
        (2093.00, 0.14, 0.08),
        (3135.96, 0.08, 0.05),
    ]
    sig = np.zeros(n)
    for freq, amp, tau in partials:
        sig += amp * np.sin(2.0 * np.pi * freq * t) * np.exp(-t / tau)

    return _apply_fades(sig, fade_in_s=0.004, fade_out_s=0.050)


def gen_reveal_bloom(rng: np.random.Generator) -> np.ndarray:
    """0.50s: warm shimmering airy swell."""
    dur = 0.50
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Smooth swell envelope peaking around 0.16s
    swell = np.sin(np.pi * (t / dur) ** 0.72) ** 1.4

    # Warm Fmaj9 chord (F4, A4, C5, E5, G5) with gentle chorus detune
    freqs = [349.23, 440.00, 523.25, 659.25, 783.99]
    amps = [0.36, 0.30, 0.28, 0.22, 0.18]
    pad = np.zeros(n)
    for f, a in zip(freqs, amps):
        pad += a * (0.65 * np.sin(2.0 * np.pi * f * t) + 0.35 * np.sin(2.0 * np.pi * (f * 1.004) * t + 0.5))

    air = _fft_bandpass(rng.standard_normal(n), 2800.0, 6800.0) * 0.22
    mix = (pad + air) * swell
    return _apply_fades(_soft_clip(mix, 1.1), fade_in_s=0.025, fade_out_s=0.060)


def gen_bite_juicy(rng: np.random.Generator) -> np.ndarray:
    """0.22s: juicy citrus membrane crunch + micro-splash."""
    dur = 0.22
    n = int(round(dur * SAMPLE_RATE))
    t = np.linspace(0.0, dur, n, endpoint=False)

    # Crisp membrane crunch
    f_crunch = 85.0 + 180.0 * np.exp(-t / 0.022)
    crunch_tone = np.sin(2.0 * np.pi * np.cumsum(f_crunch) / SAMPLE_RATE) * np.exp(-t / 0.030)
    crunch_noise = _fft_bandpass(rng.standard_normal(n), 950.0, 4600.0) * np.exp(-t / 0.045)

    # Micro-splash droplets (3 tiny resonant chirps)
    splash = _fft_bandpass(rng.standard_normal(n), 3200.0, 8200.0) * np.exp(-np.maximum(0.0, t - 0.02) / 0.055)
    droplets = np.zeros(n)
    for delay_s, f0 in [(0.025, 1450.0), (0.058, 2100.0), (0.095, 1750.0)]:
        idx = int(delay_s * SAMPLE_RATE)
        dlen = int(0.022 * SAMPLE_RATE)
        if idx + dlen < n:
            dt = np.linspace(0.0, 0.022, dlen, endpoint=False)
            chirp = np.sin(2.0 * np.pi * (f0 + 900.0 * (dt / 0.022)) * dt) * np.exp(-dt / 0.006)
            droplets[idx:idx + dlen] += 0.35 * _apply_fades(chirp, 0.001, 0.005)

    mix = 0.55 * crunch_tone + 0.65 * crunch_noise + 0.42 * splash + droplets
    return _apply_fades(_soft_clip(mix, 1.3), fade_in_s=0.002, fade_out_s=0.025)


def main() -> None:
    rng = np.random.default_rng(42)

    assets = [
        ("squish_soft.wav", gen_squish_soft(rng), 0.85),
        ("stem_snap.wav", gen_stem_snap(rng), 0.88),
        ("peel_rip_loop.wav", gen_peel_rip_loop(rng), 0.80),
        ("peel_break.wav", gen_peel_break(rng), 0.86),
        ("oil_spray.wav", gen_oil_spray(rng), 0.82),
        ("pluck_01.wav", gen_pluck(0, rng), 0.85),
        ("pluck_02.wav", gen_pluck(1, rng), 0.85),
        ("pluck_03.wav", gen_pluck(2, rng), 0.85),
        ("pluck_04.wav", gen_pluck(3, rng), 0.85),
        ("gloss_ding.wav", gen_gloss_ding(), 0.88),
        ("reveal_bloom.wav", gen_reveal_bloom(rng), 0.84),
        ("bite_juicy.wav", gen_bite_juicy(rng), 0.86),
    ]

    total_bytes = 0
    for name, samples, peak in assets:
        size = _save_wav(name, samples, peak=peak)
        total_bytes += size
        print(f"{name:20s} {size:7d} bytes ({len(samples)/SAMPLE_RATE:.2f}s)")

    print(f"TOTAL: {total_bytes} bytes ({total_bytes / 1024:.2f} KB)")
    if total_bytes > 256000:
        raise SystemExit(f"ERROR: Total size {total_bytes} bytes exceeds 256,000 bytes!")


if __name__ == "__main__":
    main()
