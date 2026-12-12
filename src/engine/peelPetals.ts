/**
 * Analytical 6-Petal Peel-Off Engine for Mandarina MAX.
 *
 * Replaces unstable Verlet spiral ribbons with deterministic analytical geometry:
 * - 6 organic wedge-like rind petals (60° each, Petal #0 facing upper-right -π/3)
 *   with shared scalloped sinusoidal tear seams (zero gaps when attached).
 * - Critically damped spring (zeta = 1.0, exact analytical step) for pullProgress:
 *   zero oscillation, zero overshoot, zero instability.
 * - Analytical 3D folded peel-back flap: cast shadow, creamy inner pith
 *   (`peel_texture_inner.webp`), crisp 3.5px #F5EFE4 3D bevel rim, and rolled
 *   glossy orange zest tip (`peel_texture_outer.webp`) with cylindrical highlight.
 * - Rigid-elastic curved 3D `DetachedPeelChunk` shells with firm citrus bounce
 *   (restitution ~0.44), impact flex, damped wobble, and arched bridge shadows.
 */

export const PETAL_COUNT = 6;
export const PETAL_SPAN_RAD = (Math.PI * 2) / PETAL_COUNT; // 60 deg
export const PETAL_0_BASE_ANGLE = -Math.PI / 3; // Upper-right crown (-60 deg)
export const PETAL_SNAP_PROGRESS = 0.72;
export const PETAL_FLICK_PROGRESS = 0.45;
export const PETAL_FLICK_SPEED_PX_S = 520;
export const PETAL_PULL_DISTANCE_RATIO = 0.92;

const CHUNK_NODE_COUNT = 13;

export type PetalStatus = 'attached' | 'pulling' | 'detached';

export interface PeelPetal {
  id: number;
  status: PetalStatus;
  baseAngle: number;
  dirX: number;
  dirY: number;
  startAngle: number;
  endAngle: number;
  leftSeamIndex: number;
  rightSeamIndex: number;
  pullProgress: number;
  targetProgress: number;
  pullVel: number;
  lateralBend: number;
  targetLateralBend: number;
  haptic25Fired: boolean;
  haptic50Fired: boolean;
}

export interface PeelTextures {
  outerImg: HTMLImageElement | null;
  innerImg: HTMLImageElement | null;
  outerPattern: CanvasPattern | null;
  innerPattern: CanvasPattern | null;
}

export interface PetalStageLayout {
  fruitCenterX: number;
  fruitCenterY: number;
  fruitRadius: number;
  stageWidth: number;
  stageHeight: number;
}

interface Vec2 {
  x: number;
  y: number;
}

export interface DetachedPeelChunk {
  localSpine: Vec2[];
  worldNodes: Vec2[];
  halfWidths: number[];
  curlPhases: number[];
  curlDir: number;
  cx: number;
  cy: number;
  vx: number;
  vy: number;
  angle: number;
  angularVel: number;
  restAngle: number;
  flex: number;
  flexVel: number;
  restitution: number;
  bounceCount: number;
  targetDeskX: number;
  settleY: number;
  settled: boolean;
  age: number;
  exitDirX: number;
  exitDirY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapAngle(a: number): number {
  let out = a;
  while (out > Math.PI) out -= Math.PI * 2;
  while (out < -Math.PI) out += Math.PI * 2;
  return out;
}

/**
 * Returns the organic scalloped angle along shared seam ray `seamIndex` (0..5)
 * at normalized radius `rNorm` in [0..1.1].
 * Adjacent petals share the exact same seam function so they interlock with zero gaps.
 */
export function seamAngleAt(seamIndex: number, rNorm: number): number {
  const s = ((seamIndex % PETAL_COUNT) + PETAL_COUNT) % PETAL_COUNT;
  const baseSeam = PETAL_0_BASE_ANGLE - PETAL_SPAN_RAD * 0.5 + s * PETAL_SPAN_RAD;
  // Fade scalloping smoothly to 0 right at the center calyx so all 6 meet cleanly
  const env = clamp(rNorm * 2.2, 0, 1);
  const scallop =
    Math.sin(rNorm * Math.PI * 2.6 + s * 1.73) * 0.042 +
    Math.sin(rNorm * Math.PI * 5.2 + s * 2.91) * 0.016;
  return baseSeam + scallop * env;
}

/**
 * Creates the 6 fresh attached tangerine rind petals.
 * Petal #0 faces upper-right (`baseAngle = -Math.PI / 3`).
 */
export function createInitialPetals(): PeelPetal[] {
  const petals: PeelPetal[] = [];
  for (let i = 0; i < PETAL_COUNT; i++) {
    const baseAngle = wrapAngle(PETAL_0_BASE_ANGLE + i * PETAL_SPAN_RAD);
    const startAngle = baseAngle - PETAL_SPAN_RAD * 0.5;
    const endAngle = baseAngle + PETAL_SPAN_RAD * 0.5;
    petals.push({
      id: i,
      status: 'attached',
      baseAngle,
      dirX: Math.cos(baseAngle),
      dirY: Math.sin(baseAngle),
      startAngle,
      endAngle,
      leftSeamIndex: i,
      rightSeamIndex: (i + 1) % PETAL_COUNT,
      pullProgress: 0,
      targetProgress: 0,
      pullVel: 0,
      lateralBend: 0,
      targetLateralBend: 0,
      haptic25Fired: false,
      haptic50Fired: false,
    });
  }
  return petals;
}

/**
 * Computes the live tear crease center and radial distance `rCrease` for a petal.
 */
export function getPetalCreaseCenter(
  petal: PeelPetal,
  cx: number,
  cy: number,
  fruitRadius: number,
): { x: number; y: number; rCrease: number } {
  const rCrease = petal.pullProgress * fruitRadius * 1.02;
  return {
    x: cx + petal.dirX * rCrease,
    y: cy + petal.dirY * rCrease * 0.95,
    rCrease,
  };
}

/**
 * Picks which `'attached'` petal to activate once a >= 6px drag vector forms.
 * - If pointerdown started near the fruit center (< 0.34 * fruitRadius), chooses
 *   whichever attached petal's outward axis `(dirX, dirY)` aligns best (`dot`) with the drag vector.
 * - If pointerdown started directly over an attached petal sector, prefers that petal
 *   unless the user is clearly dragging strongly in another attached petal's direction.
 * - If pointerdown started over an already-detached sector, falls back to best dot alignment.
 */
export function pickPetalForDrag(
  petals: PeelPetal[],
  downX: number,
  downY: number,
  dragDx: number,
  dragDy: number,
  cx: number,
  cy: number,
  fruitRadius: number,
): PeelPetal | null {
  const attached = petals.filter((p) => p.status === 'attached');
  if (attached.length === 0) return null;
  if (attached.length === 1) return attached[0];

  const dragLen = Math.hypot(dragDx, dragDy) || 1;
  const udx = dragDx / dragLen;
  const udy = dragDy / dragLen;

  const relX = downX - cx;
  const relY = downY - cy;
  const distFromCenter = Math.hypot(relX, relY);

  // Best outward-axis alignment across all attached petals
  let bestByDot = attached[0];
  let bestDot = -Infinity;
  for (let i = 0; i < attached.length; i++) {
    const p = attached[i];
    const dot = udx * p.dirX + udy * p.dirY;
    if (dot > bestDot) {
      bestDot = dot;
      bestByDot = p;
    }
  }

  // Near fruit center: purely direction-driven selection
  if (distFromCenter < fruitRadius * 0.34) {
    return bestByDot;
  }

  // Find which sector contains pointerdown
  const downAngle = Math.atan2(relY / 0.95, relX);
  let sectorPetal: PeelPetal | null = null;
  let minAngleDiff = Infinity;
  for (let i = 0; i < attached.length; i++) {
    const p = attached[i];
    const diff = Math.abs(wrapAngle(downAngle - p.baseAngle));
    if (diff < minAngleDiff) {
      minAngleDiff = diff;
      sectorPetal = p;
    }
  }

  // If user grabbed directly inside an attached petal's wedge (within ~35°)
  if (sectorPetal && minAngleDiff <= PETAL_SPAN_RAD * 0.58) {
    const sectorDot = udx * sectorPetal.dirX + udy * sectorPetal.dirY;
    // Allow sector petal unless user is clearly dragging directly away from it into another petal
    if (sectorDot > -0.25 || bestDot < 0.45) {
      return sectorPetal;
    }
  }

  return bestByDot;
}

/**
 * Advances every non-detached petal's `pullProgress` using an exact analytical
 * critically damped spring (zeta = 1.0 -> zero oscillation, zero overshoot)
 * and smoothly updates `lateralBend` clamped to [-0.35, 0.35].
 */
export function stepPetalsSpring(
  petals: PeelPetal[],
  activePetalId: number | null,
  dtSec: number,
): void {
  const dt = clamp(dtSec, 0.001, 0.033);

  for (let i = 0; i < petals.length; i++) {
    const p = petals[i];
    if (p.status === 'detached') continue;

    const isActive = p.id === activePetalId && p.status === 'pulling';
    const omega = isActive ? 26 : 15; // Critically damped natural frequency (rad/s)

    const err = p.pullProgress - p.targetProgress;
    if (Math.abs(err) > 1e-4 || Math.abs(p.pullVel) > 1e-4) {
      const exp = Math.exp(-omega * dt);
      const nextErr = (err + (p.pullVel + omega * err) * dt) * exp;
      const nextVel = (p.pullVel - omega * (p.pullVel + omega * err) * dt) * exp;
      p.pullProgress = clamp(p.targetProgress + nextErr, 0, 1);
      p.pullVel = nextVel;
      if (p.targetProgress === 0 && p.pullProgress < 0.002 && Math.abs(p.pullVel) < 0.01) {
        p.pullProgress = 0;
        p.pullVel = 0;
      }
    } else {
      p.pullProgress = p.targetProgress;
      p.pullVel = 0;
    }

    if (!isActive) {
      p.targetLateralBend = 0;
      if (p.pullProgress < 0.15) {
        p.haptic25Fired = false;
        p.haptic50Fired = false;
      }
    }

    const bendLerp = 1 - Math.exp(-14 * dt);
    p.lateralBend = clamp(
      p.lateralBend + (clamp(p.targetLateralBend, -0.35, 0.35) - p.lateralBend) * bendLerp,
      -0.35,
      0.35,
    );
  }
}

/**
 * Traces the clipped unpeeled wedge polygon for a single petal (from `rStart` to `rOuter`).
 * Uses slight angular padding on internal (non-exposed) seams so adjacent untouched petals
 * never show hairline subpixel cracks.
 */
function traceUnpeeledPetalPath(
  ctx: CanvasRenderingContext2D,
  petal: PeelPetal,
  cx: number,
  cy: number,
  fruitRadius: number,
  padLeftRad: number,
  padRightRad: number,
): void {
  const rOuter = fruitRadius * 1.12;
  const rStart = petal.pullProgress > 0.002 ? petal.pullProgress * fruitRadius * 1.02 : 0;
  const rStartNorm = rStart / fruitRadius;
  const rOuterNorm = rOuter / fruitRadius;
  const ySquash = 0.95;

  const seamSteps = 10;
  const arcSteps = 10;

  // 1) Left seam from rStart -> rOuter
  for (let s = 0; s <= seamSteps; s++) {
    const u = s / seamSteps;
    const rn = rStartNorm + (rOuterNorm - rStartNorm) * u;
    const rad = rn * fruitRadius;
    const ang = seamAngleAt(petal.leftSeamIndex, rn) - padLeftRad;
    const px = cx + Math.cos(ang) * rad;
    const py = cy + Math.sin(ang) * rad * ySquash;
    if (s === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }

  // 2) Outer rim arc from leftSeam -> rightSeam at rOuter
  const aLeftOuter = seamAngleAt(petal.leftSeamIndex, rOuterNorm) - padLeftRad;
  let aRightOuter = seamAngleAt(petal.rightSeamIndex, rOuterNorm) + padRightRad;
  if (aRightOuter < aLeftOuter) aRightOuter += Math.PI * 2;
  for (let a = 1; a <= arcSteps; a++) {
    const u = a / arcSteps;
    const ang = aLeftOuter + (aRightOuter - aLeftOuter) * u;
    ctx.lineTo(cx + Math.cos(ang) * rOuter, cy + Math.sin(ang) * rOuter * ySquash);
  }

  // 3) Right seam from rOuter -> rStart
  for (let s = 1; s <= seamSteps; s++) {
    const u = 1 - s / seamSteps;
    const rn = rStartNorm + (rOuterNorm - rStartNorm) * u;
    const rad = rn * fruitRadius;
    const ang = seamAngleAt(petal.rightSeamIndex, rn) + padRightRad;
    ctx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad * ySquash);
  }

  // 4) Inner crease arc back from rightSeam -> leftSeam (if rStart > 0)
  if (rStart > 1) {
    const aLeftInner = seamAngleAt(petal.leftSeamIndex, rStartNorm) - padLeftRad;
    let aRightInner = seamAngleAt(petal.rightSeamIndex, rStartNorm) + padRightRad;
    if (aRightInner < aLeftInner) aRightInner += Math.PI * 2;
    for (let a = 1; a < arcSteps; a++) {
      const u = 1 - a / arcSteps;
      const ang = aLeftInner + (aRightInner - aLeftInner) * u;
      // Subtle organic outward bow at the live tear crease
      const bow = Math.sin(u * Math.PI) * fruitRadius * 0.032;
      const rad = rStart + bow;
      ctx.lineTo(cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad * ySquash);
    }
  }

  ctx.closePath();
}

/**
 * Traces an exposed radial seam segment between `rFrom` and `rTo` along `seamIndex`.
 */
function traceSeamSegment(
  ctx: CanvasRenderingContext2D,
  seamIndex: number,
  cx: number,
  cy: number,
  fruitRadius: number,
  rFrom: number,
  rTo: number,
): void {
  const steps = 10;
  const ySquash = 0.95;
  ctx.beginPath();
  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    const rad = rFrom + (rTo - rFrom) * u;
    const rn = rad / fruitRadius;
    const ang = seamAngleAt(seamIndex, rn);
    const px = cx + Math.cos(ang) * rad;
    const py = cy + Math.sin(ang) * rad * ySquash;
    if (s === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
}

/**
 * Traces the live tear crease arc at `rCrease` for a pulling petal.
 */
function traceCreaseArc(
  ctx: CanvasRenderingContext2D,
  petal: PeelPetal,
  cx: number,
  cy: number,
  fruitRadius: number,
): void {
  const rCrease = petal.pullProgress * fruitRadius * 1.02;
  if (rCrease <= 1) return;
  const rn = rCrease / fruitRadius;
  const ySquash = 0.95;
  const aLeft = seamAngleAt(petal.leftSeamIndex, rn);
  let aRight = seamAngleAt(petal.rightSeamIndex, rn);
  if (aRight < aLeft) aRight += Math.PI * 2;
  const steps = 12;

  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const ang = aLeft + (aRight - aLeft) * u;
    const bow = Math.sin(u * Math.PI) * fruitRadius * 0.032;
    const rad = rCrease + bow;
    const px = cx + Math.cos(ang) * rad;
    const py = cy + Math.sin(ang) * rad * ySquash;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
}

/**
 * Layer 1 (top half): Renders the remaining unpeeled `mandarin_whole_peel.webp`
 * clipped cleanly to all unpeeled petal wedges, with a crisp 4.5px creamy `#F5EFE4`
 * pith cut rim and warm `rgba(55, 20, 0, 0.25)` cut-depth shadow along every exposed tear seam.
 *
 * Frame 0 (all 6 petals untouched) renders the seamless whole orange tangerine with ZERO seams.
 */
export function renderUnpeeledRindLayer(
  ctx: CanvasRenderingContext2D,
  offscreen: HTMLCanvasElement,
  petals: PeelPetal[],
  wholePeelImg: HTMLImageElement | null,
  drawFallbackWhole: (c: CanvasRenderingContext2D, cx: number, cy: number, r: number) => void,
  cx: number,
  cy: number,
  fruitRadius: number,
  drawSize: number,
  dpr: number,
  stageW: number,
  stageH: number,
): void {
  let anyPeeledOrPulling = false;
  let anyRemaining = false;

  for (let i = 0; i < petals.length; i++) {
    const p = petals[i];
    if (p.status === 'detached' || p.pullProgress > 0.004) {
      anyPeeledOrPulling = true;
    }
    if (p.status !== 'detached' && p.pullProgress < 0.995) {
      anyRemaining = true;
    }
  }

  if (!anyRemaining) return;

  // Seamless Frame 0 fast-path: ZERO seams, ZERO rag, ZERO offscreen overhead!
  if (!anyPeeledOrPulling) {
    if (wholePeelImg && wholePeelImg.complete && wholePeelImg.naturalWidth > 0) {
      ctx.drawImage(wholePeelImg, cx - drawSize * 0.5, cy - drawSize * 0.5, drawSize, drawSize);
    } else {
      drawFallbackWhole(ctx, cx, cy, fruitRadius);
    }
    return;
  }

  const pixelW = Math.max(1, Math.round(stageW * dpr));
  const pixelH = Math.max(1, Math.round(stageH * dpr));
  if (offscreen.width !== pixelW || offscreen.height !== pixelH) {
    offscreen.width = pixelW;
    offscreen.height = pixelH;
  }

  const octx = offscreen.getContext('2d');
  if (!octx) return;

  octx.save();
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, stageW, stageH);

  // 1) Build combined clip mask of all remaining unpeeled petals
  octx.beginPath();
  for (let i = 0; i < petals.length; i++) {
    const p = petals[i];
    if (p.status === 'detached' || p.pullProgress >= 0.995) continue;
    const prevPetal = petals[(i + PETAL_COUNT - 1) % PETAL_COUNT];
    const nextPetal = petals[(i + 1) % PETAL_COUNT];
    const padLeft =
      prevPetal.status === 'attached' && prevPetal.pullProgress <= 0.004 ? 0.008 : 0;
    const padRight =
      nextPetal.status === 'attached' && nextPetal.pullProgress <= 0.004 ? 0.008 : 0;
    traceUnpeeledPetalPath(octx, p, cx, cy, fruitRadius, padLeft, padRight);
  }
  octx.clip();

  // 2) Draw whole orange rind inside the unpeeled mask
  if (wholePeelImg && wholePeelImg.complete && wholePeelImg.naturalWidth > 0) {
    octx.drawImage(wholePeelImg, cx - drawSize * 0.5, cy - drawSize * 0.5, drawSize, drawSize);
  } else {
    drawFallbackWhole(octx, cx, cy, fruitRadius);
  }

  // 3) Paint crisp 4.5px creamy #F5EFE4 pith cut rim strictly onto existing rind pixels along exposed seams
  octx.globalCompositeOperation = 'source-atop';
  octx.strokeStyle = '#F5EFE4';
  octx.lineWidth = 5.5; // Half sits inside the clip -> crisp ~4.5px visible pith rim
  octx.lineCap = 'round';
  octx.lineJoin = 'round';

  const rOuter = fruitRadius * 1.06;
  for (let i = 0; i < petals.length; i++) {
    const p = petals[i];
    if (p.status === 'detached' || p.pullProgress >= 0.995) continue;

    // Live tear crease arc on pulling petal
    if (p.pullProgress > 0.008) {
      traceCreaseArc(octx, p, cx, cy, fruitRadius);
      octx.stroke();
    }

    // Left shared seam with previous petal
    const prevPetal = petals[(i + PETAL_COUNT - 1) % PETAL_COUNT];
    const pStart = p.pullProgress * fruitRadius * 1.02;
    const prevEnd =
      prevPetal.status === 'detached' ? rOuter : prevPetal.pullProgress * fruitRadius * 1.02;
    if (prevEnd > pStart + 2) {
      traceSeamSegment(octx, p.leftSeamIndex, cx, cy, fruitRadius, pStart, prevEnd);
      octx.stroke();
    }

    // Right shared seam with next petal
    const nextPetal = petals[(i + 1) % PETAL_COUNT];
    const nextEnd =
      nextPetal.status === 'detached' ? rOuter : nextPetal.pullProgress * fruitRadius * 1.02;
    if (nextEnd > pStart + 2) {
      traceSeamSegment(octx, p.rightSeamIndex, cx, cy, fruitRadius, pStart, nextEnd);
      octx.stroke();
    }
  }
  octx.restore();

  // 4) Blit offscreen unpeeled rind onto main canvas with warm 3mm cut-depth shadow
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(cx, cy, fruitRadius * 1.02, fruitRadius * 0.97, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.shadowColor = 'rgba(55, 20, 0, 0.25)';
  ctx.shadowOffsetX = 1.8 * dpr;
  ctx.shadowOffsetY = 3.8 * dpr;
  ctx.shadowBlur = 3.5 * dpr;
  ctx.drawImage(offscreen, 0, 0, stageW, stageH);
  ctx.restore();
}

/**
 * Layer 2: Renders the analytical 3D folded peel-back flap for any petal
 * with `pullProgress > 0.01`.
 *
 * Visually composed of:
 * 1. Soft cast shadow onto the fruit below.
 * 2. Creamy `peel_texture_inner.webp` spongy pith facing up from the live crease arc.
 * 3. Crisp `3.5px` `#F5EFE4` 3D bevel edge.
 * 4. Rolled glossy dimpled orange zest tip (`peel_texture_outer.webp`) with cylindrical highlight.
 */
export function renderActivePetalFlaps(
  ctx: CanvasRenderingContext2D,
  petals: PeelPetal[],
  textures: PeelTextures,
  cx: number,
  cy: number,
  fruitRadius: number,
): void {
  const ySquash = 0.95;

  for (let i = 0; i < petals.length; i++) {
    const p = petals[i];
    if (p.status === 'detached' || p.pullProgress <= 0.01) continue;

    const prog = clamp(p.pullProgress, 0.01, 1);
    const rCrease = prog * fruitRadius * 1.02;
    const rn = rCrease / fruitRadius;

    // Live crease arc endpoints L0..R0
    const aLeft = seamAngleAt(p.leftSeamIndex, rn);
    let aRight = seamAngleAt(p.rightSeamIndex, rn);
    if (aRight < aLeft) aRight += Math.PI * 2;
    const aMid = (aLeft + aRight) * 0.5;

    // Ensure comfortable minimum chord width near the crown so flap reads cleanly at small p
    const creaseCenterX = cx + Math.cos(aMid) * rCrease;
    const creaseCenterY = cy + Math.sin(aMid) * rCrease * ySquash;

    const rawL0x = cx + Math.cos(aLeft) * rCrease;
    const rawL0y = cy + Math.sin(aLeft) * rCrease * ySquash;
    const rawR0x = cx + Math.cos(aRight) * rCrease;
    const rawR0y = cy + Math.sin(aRight) * rCrease * ySquash;

    // Tangent perpendicular to outward axis
    const perpX = -p.dirY;
    const perpY = p.dirX;

    const rawHalfChord = Math.hypot(rawR0x - rawL0x, rawR0y - rawL0y) * 0.5;
    const minHalfChord = fruitRadius * (0.14 + 0.14 * Math.min(1, prog * 2.5));
    const baseHalfW = Math.max(rawHalfChord, minHalfChord);

    const L0x = creaseCenterX - perpX * baseHalfW;
    const L0y = creaseCenterY - perpY * baseHalfW;
    const R0x = creaseCenterX + perpX * baseHalfW;
    const R0y = creaseCenterY + perpY * baseHalfW;

    // Outward fold axis softly steered by lateralBend (NEVER sign-flips!)
    const bendAngle = p.lateralBend * 0.52;
    const cosB = Math.cos(bendAngle);
    const sinB = Math.sin(bendAngle);
    const foldDirX = p.dirX * cosB - p.dirY * sinB;
    const foldDirY = p.dirX * sinB + p.dirY * cosB;
    const foldPerpX = -foldDirY;
    const foldPerpY = foldDirX;

    // Folded length grows organically as the peel rolls back
    const foldLength = fruitRadius * (0.16 + prog * 0.86);
    const pithLen = foldLength * 0.74;
    const midWidth = baseHalfW * (1.06 + prog * 0.12);
    const tipWidth = baseHalfW * (0.72 + prog * 0.08);

    const midCenterX = creaseCenterX + foldDirX * (pithLen * 0.55);
    const midCenterY = creaseCenterY + foldDirY * (pithLen * 0.55);
    const pithEndCenterX = creaseCenterX + foldDirX * pithLen;
    const pithEndCenterY = creaseCenterY + foldDirY * pithLen;
    const tipCenterX = creaseCenterX + foldDirX * foldLength;
    const tipCenterY = creaseCenterY + foldDirY * foldLength;

    const LMx = midCenterX - foldPerpX * midWidth;
    const LMy = midCenterY - foldPerpY * midWidth;
    const RMx = midCenterX + foldPerpX * midWidth;
    const RMy = midCenterY + foldPerpY * midWidth;

    const L1x = pithEndCenterX - foldPerpX * tipWidth;
    const L1y = pithEndCenterY - foldPerpY * tipWidth;
    const R1x = pithEndCenterX + foldPerpX * tipWidth;
    const R1y = pithEndCenterY + foldPerpY * tipWidth;

    const LTipx = tipCenterX - foldPerpX * (tipWidth * 0.74);
    const LTipy = tipCenterY - foldPerpY * (tipWidth * 0.74);
    const RTipx = tipCenterX + foldPerpX * (tipWidth * 0.74);
    const RTipy = tipCenterY + foldPerpY * (tipWidth * 0.74);

    // Control point for gently bowed crease arc
    const creaseBowX = creaseCenterX + p.dirX * fruitRadius * 0.032;
    const creaseBowY = creaseCenterY + p.dirY * fruitRadius * 0.032;

    const flapAngleDeg = (Math.atan2(foldDirY, foldDirX) * 180) / Math.PI;

    const traceFullFlap = (ox = 0, oy = 0) => {
      ctx.beginPath();
      ctx.moveTo(L0x + ox, L0y + oy);
      ctx.quadraticCurveTo(LMx + ox, LMy + oy, LTipx + ox, LTipy + oy);
      ctx.quadraticCurveTo(
        tipCenterX + foldDirX * (foldLength * 0.14) + ox,
        tipCenterY + foldDirY * (foldLength * 0.14) + oy,
        RTipx + ox,
        RTipy + oy,
      );
      ctx.quadraticCurveTo(RMx + ox, RMy + oy, R0x + ox, R0y + oy);
      ctx.quadraticCurveTo(creaseBowX + ox, creaseBowY + oy, L0x + ox, L0y + oy);
      ctx.closePath();
    };

    ctx.save();

    // 1) Soft cast shadow onto the fruit below the lifted flap
    ctx.save();
    traceFullFlap(foldDirX * 3 + 2, foldDirY * 3 + 6);
    ctx.fillStyle = `rgba(38, 14, 0, ${(0.18 + prog * 0.12).toFixed(3)})`;
    ctx.filter = 'blur(4px)';
    ctx.fill();
    ctx.restore();

    // 2) 3D thickness under-edge (spongy #E8DEC9 bevel behind the pith face)
    ctx.save();
    traceFullFlap(foldDirX * 1.4, foldDirY * 1.4 + 2.2);
    ctx.fillStyle = '#E5DAC4';
    ctx.fill();
    ctx.restore();

    // 3) Creamy inner pith face (`peel_texture_inner.webp`) across the lifted flap
    ctx.save();
    traceFullFlap();
    ctx.clip();

    if (textures.innerPattern) {
      if (typeof DOMMatrix !== 'undefined' && textures.innerPattern.setTransform) {
        textures.innerPattern.setTransform(
          new DOMMatrix()
            .translate(creaseCenterX, creaseCenterY)
            .rotate(flapAngleDeg)
            .scale(0.32, 0.32),
        );
      }
      ctx.fillStyle = textures.innerPattern;
      ctx.fillRect(
        Math.min(L0x, R0x, LTipx, RTipx, LMx, RMx) - 24,
        Math.min(L0y, R0y, LTipy, RTipy, LMy, RMy) - 24,
        foldLength * 2.5 + baseHalfW * 3 + 48,
        foldLength * 2.5 + baseHalfW * 3 + 48,
      );
    } else {
      const pithGrad = ctx.createLinearGradient(
        creaseCenterX,
        creaseCenterY,
        tipCenterX,
        tipCenterY,
      );
      pithGrad.addColorStop(0, '#E8DEC8');
      pithGrad.addColorStop(0.4, '#FAF5EB');
      pithGrad.addColorStop(1, '#F2E8D5');
      ctx.fillStyle = pithGrad;
      ctx.fill();
    }

    // Fold crease ambient occlusion + soft belly highlight on creamy pith
    const pithShade = ctx.createLinearGradient(
      creaseCenterX,
      creaseCenterY,
      pithEndCenterX,
      pithEndCenterY,
    );
    pithShade.addColorStop(0, 'rgba(110, 72, 32, 0.24)');
    pithShade.addColorStop(0.28, 'rgba(255, 252, 245, 0.14)');
    pithShade.addColorStop(0.78, 'rgba(255, 250, 240, 0.04)');
    pithShade.addColorStop(1, 'rgba(120, 74, 24, 0.20)');
    ctx.fillStyle = pithShade;
    traceFullFlap();
    ctx.fill();

    // 4) Rolled glossy dimpled orange zest tip (`peel_texture_outer.webp`) at the outer curl
    const rollStartX = creaseCenterX + foldDirX * (foldLength * 0.62);
    const rollStartY = creaseCenterY + foldDirY * (foldLength * 0.62);
    const rollLStartX = rollStartX - foldPerpX * (tipWidth * 1.12);
    const rollLStartY = rollStartY - foldPerpY * (tipWidth * 1.12);
    const rollRStartX = rollStartX + foldPerpX * (tipWidth * 1.12);
    const rollRStartY = rollStartY + foldPerpY * (tipWidth * 1.12);

    ctx.beginPath();
    ctx.moveTo(rollLStartX, rollLStartY);
    ctx.quadraticCurveTo(
      pithEndCenterX - foldDirX * (foldLength * 0.06),
      pithEndCenterY - foldDirY * (foldLength * 0.06),
      rollRStartX,
      rollRStartY,
    );
    ctx.lineTo(R1x + foldPerpX * 6, R1y + foldPerpY * 6);
    ctx.lineTo(RTipx + foldDirX * 12, RTipy + foldDirY * 12);
    ctx.lineTo(LTipx + foldDirX * 12, LTipy + foldDirY * 12);
    ctx.lineTo(L1x - foldPerpX * 6, L1y - foldPerpY * 6);
    ctx.closePath();

    if (textures.outerPattern) {
      if (typeof DOMMatrix !== 'undefined' && textures.outerPattern.setTransform) {
        textures.outerPattern.setTransform(
          new DOMMatrix()
            .translate(pithEndCenterX, pithEndCenterY)
            .rotate(flapAngleDeg)
            .scale(0.32, 0.32),
        );
      }
      ctx.fillStyle = textures.outerPattern;
      ctx.fill();
    } else {
      const zestGrad = ctx.createLinearGradient(
        rollStartX,
        rollStartY,
        tipCenterX,
        tipCenterY,
      );
      zestGrad.addColorStop(0, '#E85A00');
      zestGrad.addColorStop(0.5, '#FF7614');
      zestGrad.addColorStop(1, '#CC4400');
      ctx.fillStyle = zestGrad;
      ctx.fill();
    }

    // Cylindrical specular highlight across the rolled orange zest crest
    const cylGrad = ctx.createLinearGradient(
      rollStartX,
      rollStartY,
      tipCenterX + foldDirX * (foldLength * 0.14),
      tipCenterY + foldDirY * (foldLength * 0.14),
    );
    cylGrad.addColorStop(0, 'rgba(90, 26, 0, 0.34)');
    cylGrad.addColorStop(0.36, 'rgba(255, 232, 180, 0.34)');
    cylGrad.addColorStop(0.65, 'rgba(255, 160, 60, 0.05)');
    cylGrad.addColorStop(1, 'rgba(95, 28, 0, 0.38)');
    ctx.fillStyle = cylGrad;
    ctx.fill();

    // Subtle 2.5px creamy pith lip separating rolled zest from inner pith
    ctx.beginPath();
    ctx.moveTo(rollLStartX, rollLStartY);
    ctx.quadraticCurveTo(
      pithEndCenterX - foldDirX * (foldLength * 0.06),
      pithEndCenterY - foldDirY * (foldLength * 0.06),
      rollRStartX,
      rollRStartY,
    );
    ctx.strokeStyle = 'rgba(245, 239, 228, 0.88)';
    ctx.lineWidth = 2.4;
    ctx.stroke();

    ctx.restore();

    // 5) Crisp 3.5px #F5EFE4 3D bevel edge around the entire folded flap
    ctx.save();
    traceFullFlap();
    ctx.strokeStyle = '#F5EFE4';
    ctx.lineWidth = 3.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }
}

/**
 * Projects a DetachedPeelChunk's proud C-arch local spine into world coordinates.
 */
function projectChunkNodes(c: DetachedPeelChunk): void {
  const cosA = Math.cos(c.angle);
  const sinA = Math.sin(c.angle);
  const flexClamped = clamp(c.flex, -0.32, 0.32);
  const scaleX = 1 + flexClamped * 0.24;
  const scaleY = 1 - flexClamped * 0.3;

  for (let i = 0; i < c.localSpine.length; i++) {
    const lx = c.localSpine[i].x * scaleX;
    const ly = c.localSpine[i].y * scaleY;
    c.worldNodes[i].x = c.cx + lx * cosA - ly * sinA;
    c.worldNodes[i].y = c.cy + lx * sinA + ly * cosA;
  }
}

/**
 * Creates a rigid-elastic curved 3D tangerine peel shell (`DetachedPeelChunk`)
 * launched onto a clean perimeter tablecloth slot around the fruit (never piling
 * on top of the fruit center or covering the bottom-left stem).
 */
export function createDetachedPeelChunk(
  petal: PeelPetal,
  layout: PetalStageLayout,
  launchVx: number,
  launchVy: number,
  slotIndex: number,
): DetachedPeelChunk {
  const { fruitCenterX, fruitCenterY, fruitRadius, stageWidth, stageHeight } = layout;

  // 6 clean perimeter tablecloth slots around the tangerine (avoiding bottom-left stem)
  const perimeterSlots: Array<{ x: number; y: number; exitX: number; exitY: number }> = [
    // 0: Top-right
    {
      x: fruitCenterX + fruitRadius * 0.92,
      y: fruitCenterY - fruitRadius * 0.78,
      exitX: 1,
      exitY: -0.7,
    },
    // 1: Mid-right
    {
      x: fruitCenterX + fruitRadius * 1.12,
      y: fruitCenterY + fruitRadius * 0.14,
      exitX: 1,
      exitY: 0.15,
    },
    // 2: Bottom-right
    {
      x: fruitCenterX + fruitRadius * 0.88,
      y: fruitCenterY + fruitRadius * 0.94,
      exitX: 0.9,
      exitY: 0.9,
    },
    // 3: Bottom-center-right
    {
      x: fruitCenterX + fruitRadius * 0.22,
      y: fruitCenterY + fruitRadius * 1.14,
      exitX: 0.25,
      exitY: 1,
    },
    // 4: Mid-left (above bottom-left stem)
    {
      x: fruitCenterX - fruitRadius * 1.12,
      y: fruitCenterY - fruitRadius * 0.08,
      exitX: -1,
      exitY: -0.1,
    },
    // 5: Top-left
    {
      x: fruitCenterX - fruitRadius * 0.88,
      y: fruitCenterY - fruitRadius * 0.84,
      exitX: -0.95,
      exitY: -0.75,
    },
  ];

  const slot = perimeterSlots[petal.id % perimeterSlots.length] ?? perimeterSlots[slotIndex % 6];
  const targetDeskX = clamp(slot.x + (Math.random() - 0.5) * 12, 38, stageWidth - 38);
  const settleY = clamp(slot.y + (Math.random() - 0.5) * 10, 44, stageHeight - 20);

  // Start near the peeled petal's outer rim
  const startR = fruitRadius * 0.96;
  const startX = fruitCenterX + petal.dirX * startR;
  const startY = fruitCenterY + petal.dirY * startR * 0.95;

  // Build proud C-arch shell spine (ends point down +Y, crest arches proudly up -Y)
  const totalLen = clamp(fruitRadius * 0.88, 62, 108);
  const totalArcRad = Math.PI * 1.08;
  const baseRadius = totalLen / totalArcRad;
  const startPhi = Math.PI + (Math.PI - totalArcRad) * 0.5;
  const curlDir = petal.dirX >= 0 ? 1 : -1;

  const localSpine: Vec2[] = [];
  const halfWidths: number[] = [];
  const curlPhases: number[] = [];
  const baseHalfW = clamp(fruitRadius * 0.145, 12, 20);

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < CHUNK_NODE_COUNT; i++) {
    const u = i / (CHUNK_NODE_COUNT - 1);
    const phi = startPhi + u * totalArcRad;
    const radScale = 1 - Math.abs(u - 0.5) * 0.12;
    const lx = Math.cos(phi) * baseRadius * radScale * curlDir;
    const ly = Math.sin(phi) * baseRadius * radScale;
    localSpine.push({ x: lx, y: ly });
    sumX += lx;
    sumY += ly;

    // Tapered organic wedge shell silhouette
    const widthEnv = Math.sin(u * Math.PI) * 0.52 + 0.48;
    halfWidths.push(baseHalfW * widthEnv);

    // Show glossy orange zest across the proud outer arch crest, creamy pith near curled tips
    curlPhases.push(Math.cos((u - 0.5) * Math.PI * 1.35));
  }

  sumX /= CHUNK_NODE_COUNT;
  sumY /= CHUNK_NODE_COUNT;
  for (let i = 0; i < CHUNK_NODE_COUNT; i++) {
    localSpine[i].x -= sumX;
    localSpine[i].y -= sumY;
  }

  const restAngle = (petal.id % 2 === 0 ? 1 : -1) * (0.1 + (petal.id % 3) * 0.08);
  const initialAngle = restAngle + (Math.random() - 0.5) * 0.55;

  const tossVx = clamp((targetDeskX - startX) * 2.5 + launchVx * 0.25, -340, 340);
  const tossVy = clamp(-155 - Math.random() * 65 + launchVy * 0.18, -300, -85);

  const worldNodes: Vec2[] = Array.from({ length: CHUNK_NODE_COUNT }, () => ({
    x: startX,
    y: startY,
  }));

  const chunk: DetachedPeelChunk = {
    localSpine,
    worldNodes,
    halfWidths,
    curlPhases,
    curlDir,
    cx: startX,
    cy: startY,
    vx: tossVx,
    vy: tossVy,
    angle: initialAngle,
    angularVel: curlDir * (2.4 + Math.random() * 2.1),
    restAngle,
    flex: 0.1,
    flexVel: -2.4,
    restitution: 0.42 + Math.random() * 0.04, // ~0.44 firm elastic citrus bounce
    bounceCount: 0,
    targetDeskX,
    settleY,
    settled: false,
    age: 0,
    exitDirX: slot.exitX,
    exitDirY: slot.exitY,
  };

  projectChunkNodes(chunk);
  return chunk;
}

/**
 * Updates all fallen rigid-elastic curved 3D peel shells on the linen tablecloth:
 * firm elastic bounce (restitution ~0.44), impact flex oscillation, and damped wobble.
 */
export function updateDetachedPeelChunks(
  chunks: DetachedPeelChunk[],
  layout: PetalStageLayout,
  dtSec: number,
): void {
  const dt = clamp(dtSec, 0.004, 0.025);
  const gravity = 1080;
  const { fruitCenterX, fruitCenterY, fruitRadius, stageWidth, stageHeight } = layout;
  const exclusionRadius = fruitRadius * 1.08;

  for (let idx = 0; idx < chunks.length; idx++) {
    const c = chunks[idx];
    c.age += dt;
    if (c.settled) continue;

    // Gentle horizontal guidance toward assigned perimeter slot while airborne
    if (c.bounceCount === 0) {
      const guideAx = clamp((c.targetDeskX - c.cx) * 4.5, -420, 420);
      c.vx += guideAx * dt;
    }

    c.vy += gravity * dt;
    c.vx *= Math.exp(-0.95 * dt);
    c.cx += c.vx * dt;
    c.cy += c.vy * dt;
    c.angle += c.angularVel * dt;
    c.angularVel *= Math.exp(-1.9 * dt);

    // Elastic C-arch flex spring
    const flexAcc = -250 * c.flex - 12 * c.flexVel;
    c.flexVel += flexAcc * dt;
    c.flex = clamp(c.flex + c.flexVel * dt, -0.32, 0.32);

    // Keep clear of fruit center so fallen shells frame the tangerine cleanly
    const fdx = c.cx - fruitCenterX;
    const fdy = c.cy - fruitCenterY;
    const fDist = Math.hypot(fdx, fdy);
    if (fDist < exclusionRadius && fDist > 0.1) {
      const push = exclusionRadius - fDist;
      const nx = fdx / fDist;
      const ny = fdy / fDist;
      c.cx += nx * push * 0.42;
      c.cy += ny * push * 0.42;
    }

    // Stage horizontal margins
    const marginX = 28;
    if (c.cx < marginX) {
      c.cx = marginX;
      c.vx = Math.abs(c.vx) * 0.45;
      c.angularVel *= -0.6;
    } else if (c.cx > stageWidth - marginX) {
      c.cx = stageWidth - marginX;
      c.vx = -Math.abs(c.vx) * 0.45;
      c.angularVel *= -0.6;
    }

    projectChunkNodes(c);

    let maxY = -Infinity;
    let contactX = c.cx;
    for (let i = 0; i < c.worldNodes.length; i++) {
      const bottomY = c.worldNodes[i].y + c.halfWidths[i] * 0.42;
      if (bottomY > maxY) {
        maxY = bottomY;
        contactX = c.worldNodes[i].x;
      }
    }

    const floorY = Math.min(stageHeight - 14, c.settleY);
    if (maxY >= floorY) {
      c.cy -= maxY - floorY;

      if (c.vy > 40) {
        const impactSpeed = c.vy;
        c.vy = -impactSpeed * c.restitution;
        c.vx *= 0.72;
        const contactOffset = contactX - c.cx;
        c.angularVel = clamp(c.angularVel * 0.55 - contactOffset * 0.09, -7, 7);
        c.flexVel += clamp(impactSpeed * 0.011, 1.4, 5.4);
        c.bounceCount += 1;
      } else {
        c.vy = 0;
        c.vx *= Math.exp(-10 * dt);
        const angleErr = wrapAngle(c.restAngle - c.angle);
        const rotSpringAcc = angleErr * 58 - c.angularVel * 5.6;
        c.angularVel += rotSpringAcc * dt;
      }

      projectChunkNodes(c);
    }

    const angleErr = Math.abs(wrapAngle(c.restAngle - c.angle));
    if (
      (c.age > 0.55 &&
        c.bounceCount >= 1 &&
        Math.abs(c.vy) < 4 &&
        Math.abs(c.vx) < 8 &&
        Math.abs(c.angularVel) < 0.08 &&
        angleErr < 0.04 &&
        Math.abs(c.flex) < 0.015 &&
        Math.abs(c.flexVel) < 0.08) ||
      c.age > 2.8
    ) {
      c.settled = true;
    }
  }
}

/**
 * Renders all fallen `DetachedPeelChunk` rigid-elastic curved 3D shells
 * with arched bridge ground shadows, 3mm #F5EFE4 pith rim, inner pith texture,
 * and outer dimpled zest texture. Smoothly glides off-screen during outro.
 */
export function renderDetachedPeelChunks(
  ctx: CanvasRenderingContext2D,
  chunks: DetachedPeelChunk[],
  textures: PeelTextures,
  outroGlideT = 0,
): void {
  const glide = clamp(outroGlideT, 0, 1);
  const easedGlide = glide * glide * (3 - 2 * glide);
  const opacity = 0.98 * (1 - easedGlide);
  if (opacity <= 0.01) return;

  for (let idx = 0; idx < chunks.length; idx++) {
    const c = chunks[idx];
    const nodes = c.worldNodes;
    const count = nodes.length;
    const n = count - 1;
    if (n < 1) continue;

    ctx.save();
    ctx.globalAlpha = opacity;
    if (easedGlide > 0.001) {
      ctx.translate(c.exitDirX * easedGlide * 140, c.exitDirY * easedGlide * 100);
    }

    const leftX = new Float32Array(count);
    const leftY = new Float32Array(count);
    const rightX = new Float32Array(count);
    const rightY = new Float32Array(count);

    let minX = Infinity;
    let maxX = -Infinity;
    let maxLift = 0;

    for (let i = 0; i < count; i++) {
      const prev = nodes[Math.max(0, i - 1)];
      const next = nodes[Math.min(n, i + 1)];
      const dx = next.x - prev.x;
      const dy = next.y - prev.y;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const hw = c.halfWidths[i];

      leftX[i] = nodes[i].x + nx * hw;
      leftY[i] = nodes[i].y + ny * hw;
      rightX[i] = nodes[i].x - nx * hw;
      rightY[i] = nodes[i].y - ny * hw;

      if (nodes[i].x < minX) minX = nodes[i].x;
      if (nodes[i].x > maxX) maxX = nodes[i].x;
      const lift = Math.max(0, c.settleY - nodes[i].y);
      if (lift > maxLift) maxLift = lift;
    }

    const traceChunk = (ox = 0, oy = 0, startIdx = 0, endIdx = n) => {
      ctx.beginPath();
      ctx.moveTo(leftX[startIdx] + ox, leftY[startIdx] + oy);
      for (let i = startIdx + 1; i <= endIdx; i++) {
        ctx.lineTo(leftX[i] + ox, leftY[i] + oy);
      }
      for (let i = endIdx; i >= startIdx; i--) {
        ctx.lineTo(rightX[i] + ox, rightY[i] + oy);
      }
      ctx.closePath();
    };

    // 1) Arched bridge ground shadow on linen tablecloth
    const bridgeCx = (minX + maxX) * 0.5;
    const bridgeHalfW = Math.max(14, (maxX - minX) * 0.56);
    const heightFade = clamp(1 - maxLift / 150, 0.28, 1);

    ctx.save();
    const ambGrad = ctx.createRadialGradient(
      bridgeCx,
      c.settleY - 1,
      bridgeHalfW * 0.12,
      bridgeCx,
      c.settleY - 1,
      bridgeHalfW * 1.16,
    );
    ambGrad.addColorStop(0, `rgba(28, 14, 4, ${(0.24 * heightFade).toFixed(3)})`);
    ambGrad.addColorStop(0.62, `rgba(28, 14, 4, ${(0.12 * heightFade).toFixed(3)})`);
    ambGrad.addColorStop(1, 'rgba(28, 14, 4, 0)');
    ctx.translate(bridgeCx, c.settleY - 1);
    ctx.scale(1, 0.28);
    ctx.beginPath();
    ctx.arc(0, 0, bridgeHalfW * 1.16, 0, Math.PI * 2);
    ctx.fillStyle = ambGrad;
    ctx.fill();
    ctx.restore();

    // Soft cast shadow tracking the arched shell
    ctx.save();
    traceChunk(2, 6);
    ctx.fillStyle = `rgba(36, 14, 0, ${(0.16 * heightFade).toFixed(3)})`;
    ctx.filter = 'blur(3px)';
    ctx.fill();
    ctx.restore();

    // 2) Crisp 3mm creamy #F5EFE4 pith cross-section thickness underneath
    ctx.save();
    traceChunk(1.2, 2.8);
    ctx.fillStyle = '#E8DEC9';
    ctx.fill();
    ctx.strokeStyle = '#F5EFE4';
    ctx.lineWidth = 3.0;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    // 3) Render inner pith runs (`peel_texture_inner.webp`) & outer zest runs (`peel_texture_outer.webp`)
    const runs: Array<{ start: number; end: number; isOuter: boolean }> = [];
    let runStart = 0;
    let runOuter = c.curlPhases[0] >= 0;
    for (let i = 1; i <= n; i++) {
      const isOuter = c.curlPhases[i] >= 0;
      if (isOuter !== runOuter) {
        runs.push({ start: runStart, end: i, isOuter: runOuter });
        runStart = i;
        runOuter = isOuter;
      }
    }
    runs.push({ start: runStart, end: n, isOuter: runOuter });

    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      const run = runs[rIdx];
      if (run.end <= run.start) continue;
      const mid = Math.floor((run.start + run.end) * 0.5);
      const midNext = Math.min(n, mid + 1);
      const angleRad = Math.atan2(
        nodes[midNext].y - nodes[mid].y,
        nodes[midNext].x - nodes[mid].x,
      );

      ctx.save();
      traceChunk(0, 0, run.start, run.end);

      const pattern = run.isOuter ? textures.outerPattern : textures.innerPattern;
      if (pattern) {
        if (typeof DOMMatrix !== 'undefined' && pattern.setTransform) {
          pattern.setTransform(
            new DOMMatrix()
              .translate(nodes[run.start].x, nodes[run.start].y)
              .rotate((angleRad * 180) / Math.PI)
              .scale(0.32, 0.32),
          );
        }
        ctx.fillStyle = pattern;
        ctx.fill();
      } else {
        const grad = ctx.createLinearGradient(
          leftX[mid],
          leftY[mid],
          rightX[mid],
          rightY[mid],
        );
        if (run.isOuter) {
          grad.addColorStop(0, '#FF9629');
          grad.addColorStop(0.5, '#FF6B00');
          grad.addColorStop(1, '#D64E00');
        } else {
          grad.addColorStop(0, '#FCF8F0');
          grad.addColorStop(0.55, '#F5EFE4');
          grad.addColorStop(1, '#E2D6C1');
        }
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // 3D cylindrical volume highlight & underside shadow
      const volGrad = ctx.createLinearGradient(
        leftX[mid],
        leftY[mid],
        rightX[mid],
        rightY[mid],
      );
      if (run.isOuter) {
        volGrad.addColorStop(0, 'rgba(255, 244, 210, 0.25)');
        volGrad.addColorStop(0.45, 'rgba(255, 160, 60, 0)');
        volGrad.addColorStop(1, 'rgba(95, 28, 0, 0.28)');
      } else {
        volGrad.addColorStop(0, 'rgba(255, 252, 245, 0.22)');
        volGrad.addColorStop(0.55, 'rgba(245, 239, 228, 0)');
        volGrad.addColorStop(1, 'rgba(128, 102, 72, 0.24)');
      }
      ctx.fillStyle = volGrad;
      ctx.fill();
      ctx.restore();
    }

    // 4) Crisp 3mm #F5EFE4 inner white pith rim outline
    ctx.save();
    traceChunk();
    ctx.strokeStyle = 'rgba(245, 239, 228, 0.96)';
    ctx.lineWidth = 2.6;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }
}
