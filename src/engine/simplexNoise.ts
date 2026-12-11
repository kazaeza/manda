/**
 * Fast deterministic 1D Simplex / gradient noise for organic citrus peel tear edges.
 * Zero per-call allocations so it stays 60fps-safe inside canvas brush loops.
 */

const PERM_SIZE = 256;

function buildPermutation(seed: number): Uint8Array {
  const p = new Uint8Array(PERM_SIZE);
  for (let i = 0; i < PERM_SIZE; i++) {
    p[i] = i;
  }

  let s = (seed | 0) || 1337;
  for (let i = PERM_SIZE - 1; i > 0; i--) {
    // Mulberry32-style deterministic integer step
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const rand = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const j = Math.floor(rand * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }

  const perm = new Uint8Array(PERM_SIZE * 2);
  for (let i = 0; i < PERM_SIZE * 2; i++) {
    perm[i] = p[i & 255];
  }
  return perm;
}

function grad1D(hash: number, x: number): number {
  const h = hash & 15;
  let grad = 1 + (h & 7); // 1..8
  if ((h & 8) !== 0) {
    grad = -grad;
  }
  return grad * x;
}

export interface Simplex1D {
  /** Returns smooth noise in approximately [-1, 1]. */
  noise(x: number): number;
  /** Fractal Brownian Motion (multi-octave) in approximately [-1, 1]. */
  fbm(x: number, octaves?: number): number;
}

export function createSimplex1D(seed = 202612): Simplex1D {
  const perm = buildPermutation(seed);

  function noise(x: number): number {
    const i0 = Math.floor(x);
    const i1 = i0 + 1;
    const x0 = x - i0;
    const x1 = x0 - 1;

    let t0 = 1 - x0 * x0;
    t0 *= t0;
    const n0 = t0 * t0 * grad1D(perm[i0 & 255], x0);

    let t1 = 1 - x1 * x1;
    t1 *= t1;
    const n1 = t1 * t1 * grad1D(perm[i1 & 255], x1);

    // Scale factor normalizes peak output to [-1, 1]
    return 0.395 * (n0 + n1);
  }

  function fbm(x: number, octaves = 3): number {
    let value = 0;
    let amplitude = 0.58;
    let frequency = 1;
    let norm = 0;

    for (let i = 0; i < octaves; i++) {
      value += amplitude * noise(x * frequency);
      norm += amplitude;
      frequency *= 2.15;
      amplitude *= 0.48;
    }

    return norm > 0 ? value / norm : 0;
  }

  return { noise, fbm };
}

const defaultSimplex = createSimplex1D(4219);

/**
 * Default 1D simplex noise in [-1, 1].
 */
export function simplex1D(x: number): number {
  return defaultSimplex.noise(x);
}

/**
 * Computes a natural ragged citrus peel edge offset in pixels (±amplitude).
 * Spec: ±3..5px ragged citrus tear boundary.
 */
export function raggedCitrusOffset(s: number, amplitude = 4.2): number {
  return defaultSimplex.fbm(s, 3) * amplitude;
}
