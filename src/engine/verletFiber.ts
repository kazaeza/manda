export interface VerletNode {
  x: number;
  y: number;
  oldX: number;
  oldY: number;
  restX: number;
  restY: number;
}

export type FiberState = 'attached' | 'falling' | 'gone';

export interface PithFiber {
  id: number;
  sectorIndex: number;
  /** Angle of this fiber's sector in radians */
  angle: number;
  /** Angular width of the sector (2 * PI / 14) */
  sectorSpan: number;
  nodes: VerletNode[];
  segmentLength: number;
  /** Natural distance from p0 to p6 at rest */
  restTipDistance: number;
  /** Visual thickness multiplier (0.9..1.15) for organic variety */
  thicknessScale: number;
  /** Slight curvature sign */
  curveDir: number;
  state: FiberState;
  /** Alpha for fade-out while tumbling */
  alpha: number;
  /** Elapsed time in seconds since plucked */
  fallTime: number;
  /** Angular spin velocity when falling */
  spinVel: number;
  /** Center of mass rotation angle when falling */
  fallAngle: number;
  /** Sector albedo opacity (1 -> 0 over 220ms after pluck) */
  sectorOpacity: number;
  /** Timestamp (ms) when pluck occurred, or -1 */
  pluckedAtMs: number;
}

export interface TableWisp {
  /** Normalized offset relative to fruit center (in units of fruitRadius) */
  nx: number;
  ny: number;
  angle: number;
  lengthFactor: number;
  curve: number;
  thickness: number;
  alpha: number;
}

export const FIBER_COUNT = 14;
export const NODES_PER_FIBER = 7;
export const HITBOX_CAPSULE_RADIUS = 44;
export const PLUCK_DISTANCE_PX = 55;
export const FLICK_SPEED_PX_S = 700;
export const FLICK_MIN_STRETCH_PX = 36;
export const HAPTIC_STEP_PX = 12;
export const SECTOR_FADE_MS = 220;

const GRAVITY_PX_S2 = 940;
const ATTACHED_DAMPING = 0.86;
const FALLING_DAMPING = 0.97;
const CONSTRAINT_ITERATIONS = 5;

/** Deterministic pseudo-random helper so layout is organic yet consistent */
function seededNoise(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Create 14 radial Verlet pith fibers distributed evenly around the mandarin,
 * anchored in segment grooves near the hub and draping along the segment ribs.
 */
export function createPithFibers(
  cx: number,
  cy: number,
  fruitRadius: number,
): PithFiber[] {
  const sectorSpan = (Math.PI * 2) / FIBER_COUNT;
  const fibers: PithFiber[] = [];

  for (let i = 0; i < FIBER_COUNT; i++) {
    const jitterAngle = (seededNoise(i * 3 + 1) - 0.5) * sectorSpan * 0.24;
    const baseAngle = -Math.PI * 0.5 + i * sectorSpan + jitterAngle;

    // Anchor p0 near the central hub groove (10%..22% of radius)
    const innerFrac = 0.1 + seededNoise(i * 5 + 2) * 0.12;
    // Tip p6 reaches toward the outer rib (76%..94% of radius)
    const outerFrac = 0.76 + seededNoise(i * 7 + 3) * 0.18;
    const curveDir = i % 2 === 0 ? 1 : -1;
    const curveAmp = (0.045 + seededNoise(i * 11 + 4) * 0.055) * fruitRadius;

    const nodes: VerletNode[] = [];
    for (let n = 0; n < NODES_PER_FIBER; n++) {
      const t = n / (NODES_PER_FIBER - 1);
      const r = (innerFrac + (outerFrac - innerFrac) * t) * fruitRadius;
      // Gentle S-curve / natural rib drape perpendicular to radial direction
      const perpAngle = baseAngle + Math.PI * 0.5;
      const arch =
        Math.sin(t * Math.PI) * curveDir * curveAmp +
        Math.sin(t * Math.PI * 2) * curveDir * curveAmp * 0.28;

      const x = cx + Math.cos(baseAngle) * r + Math.cos(perpAngle) * arch;
      const y = cy + Math.sin(baseAngle) * r + Math.sin(perpAngle) * arch;
      nodes.push({
        x,
        y,
        oldX: x,
        oldY: y,
        restX: x,
        restY: y,
      });
    }

    // Compute average segment length & rest tip distance
    let totalSegLen = 0;
    for (let n = 1; n < NODES_PER_FIBER; n++) {
      const dx = nodes[n].x - nodes[n - 1].x;
      const dy = nodes[n].y - nodes[n - 1].y;
      totalSegLen += Math.hypot(dx, dy);
    }
    const segmentLength = totalSegLen / (NODES_PER_FIBER - 1);
    const tipDx = nodes[NODES_PER_FIBER - 1].x - nodes[0].x;
    const tipDy = nodes[NODES_PER_FIBER - 1].y - nodes[0].y;
    const restTipDistance = Math.hypot(tipDx, tipDy);

    fibers.push({
      id: i,
      sectorIndex: i,
      angle: baseAngle,
      sectorSpan,
      nodes,
      segmentLength,
      restTipDistance,
      thicknessScale: 0.92 + seededNoise(i * 13 + 5) * 0.24,
      curveDir,
      state: 'attached',
      alpha: 1,
      fallTime: 0,
      spinVel: 0,
      fallAngle: 0,
      sectorOpacity: 1,
      pluckedAtMs: -1,
    });
  }

  return fibers;
}

/**
 * Re-project existing fibers when viewport/stage resizes without losing pluck state.
 */
export function remapFibersToStage(
  fibers: PithFiber[],
  oldCx: number,
  oldCy: number,
  oldRadius: number,
  newCx: number,
  newCy: number,
  newRadius: number,
): void {
  if (oldRadius <= 0 || newRadius <= 0) return;
  const scale = newRadius / oldRadius;

  for (let i = 0; i < fibers.length; i++) {
    const f = fibers[i];
    f.segmentLength *= scale;
    f.restTipDistance *= scale;
    for (let n = 0; n < f.nodes.length; n++) {
      const node = f.nodes[n];
      node.x = newCx + (node.x - oldCx) * scale;
      node.y = newCy + (node.y - oldCy) * scale;
      node.oldX = newCx + (node.oldX - oldCx) * scale;
      node.oldY = newCy + (node.oldY - oldCy) * scale;
      node.restX = newCx + (node.restX - oldCx) * scale;
      node.restY = newCy + (node.restY - oldCy) * scale;
    }
  }
}

/**
 * 3 delicate pith wisps resting on the ceramic table below-right of the fruit
 * (matching Reference Screen 2).
 */
export function createInitialTableWisps(): TableWisp[] {
  return [
    {
      nx: 0.42,
      ny: 1.24,
      angle: -0.58,
      lengthFactor: 0.28,
      curve: 0.26,
      thickness: 2.3,
      alpha: 0.88,
    },
    {
      nx: 0.82,
      ny: 1.12,
      angle: 0.72,
      lengthFactor: 0.34,
      curve: -0.22,
      thickness: 2.5,
      alpha: 0.92,
    },
    {
      nx: 0.64,
      ny: 1.36,
      angle: 0.25,
      lengthFactor: 0.19,
      curve: 0.18,
      thickness: 1.9,
      alpha: 0.74,
    },
  ];
}

/** Minimum distance from point (px, py) to line segment (ax, ay)-(bx, by). */
function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const apx = px - ax;
  const apy = py - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-6) {
    return apx * apx + apy * apy;
  }
  let t = (apx * abx + apy * aby) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

/**
 * Find the nearest attached fiber within the 44px capsule hitbox.
 */
export function findNearestFiberInCapsule(
  fibers: readonly PithFiber[],
  px: number,
  py: number,
  capsuleRadius = HITBOX_CAPSULE_RADIUS,
): PithFiber | null {
  let bestFiber: PithFiber | null = null;
  let bestDistSq = capsuleRadius * capsuleRadius;

  for (let i = 0; i < fibers.length; i++) {
    const fiber = fibers[i];
    if (fiber.state !== 'attached') continue;
    const nodes = fiber.nodes;

    for (let n = 0; n < nodes.length - 1; n++) {
      const dSq = pointToSegmentDistSq(
        px,
        py,
        nodes[n].x,
        nodes[n].y,
        nodes[n + 1].x,
        nodes[n + 1].y,
      );
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestFiber = fiber;
      }
    }
  }

  return bestFiber;
}

/**
 * Release anchor p0 and impart a crisp spring snap impulse so the fiber
 * tumbles down off-screen with rotation and fade-out.
 */
export function pluckFiber(
  fiber: PithFiber,
  pullX: number,
  pullY: number,
  nowMs: number,
): void {
  if (fiber.state !== 'attached') return;
  fiber.state = 'falling';
  fiber.pluckedAtMs = nowMs;
  fiber.fallTime = 0;
  fiber.alpha = 1;

  const p0 = fiber.nodes[0];
  const dx = pullX - p0.x;
  const dy = pullY - p0.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = dx / len;
  const ny = dy / len;

  // Apply snap impulse along pull vector + slight upward lift
  const snapSpeed = 4.2;
  fiber.spinVel = (nx >= 0 ? 1 : -1) * (2.6 + seededNoise(fiber.id * 17) * 2.4);

  for (let n = 0; n < fiber.nodes.length; n++) {
    const node = fiber.nodes[n];
    const t = n / (fiber.nodes.length - 1);
    const impulse = snapSpeed * (1.2 - 0.5 * t);
    node.oldX = node.x - nx * impulse - (seededNoise(n + fiber.id) - 0.5) * 1.4;
    node.oldY = node.y - ny * impulse + 1.1; // slight upward pop (negative vy)
  }
}

export function easeOutCubic(t: number): number {
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

/**
 * Advance Verlet simulation for all fibers and update sector fade opacities.
 * Returns true if any sector opacity changed this frame (so offscreen mask can update).
 */
export function stepVerletFibers(
  fibers: PithFiber[],
  dtSec: number,
  nowMs: number,
  grabbedFiberId: number | null,
  pointerX: number,
  pointerY: number,
  stageHeight: number,
): boolean {
  const dt = Math.min(Math.max(dtSec, 0.001), 0.033);
  const dtSq = dt * dt;
  let sectorChanged = false;

  for (let i = 0; i < fibers.length; i++) {
    const fiber = fibers[i];

    // Update sector fade-out (1 -> 0 over 220ms easeOutCubic)
    if (fiber.pluckedAtMs >= 0 && fiber.sectorOpacity > 0) {
      const elapsed = nowMs - fiber.pluckedAtMs;
      const progress = easeOutCubic(elapsed / SECTOR_FADE_MS);
      const nextOpacity = Math.max(0, 1 - progress);
      if (Math.abs(nextOpacity - fiber.sectorOpacity) > 0.001 || nextOpacity === 0) {
        fiber.sectorOpacity = nextOpacity;
        sectorChanged = true;
      }
    }

    if (fiber.state === 'gone') continue;

    const nodes = fiber.nodes;
    const count = nodes.length;
    const isGrabbed = fiber.state === 'attached' && fiber.id === grabbedFiberId;

    if (fiber.state === 'attached') {
      // Verlet integration for non-anchored nodes
      for (let n = 1; n < count; n++) {
        const node = nodes[n];
        const vx = (node.x - node.oldX) * ATTACHED_DAMPING;
        const vy = (node.y - node.oldY) * ATTACHED_DAMPING;
        node.oldX = node.x;
        node.oldY = node.y;
        node.x += vx;
        node.y += vy;

        if (!isGrabbed) {
          // Gentle elastic return toward resting rib contour
          const spring = 0.16;
          node.x += (node.restX - node.x) * spring;
          node.y += (node.restY - node.y) * spring;
        } else if (n < count - 1) {
          // Slight natural sag under gravity when taut
          node.y += GRAVITY_PX_S2 * 0.08 * dtSq;
        }
      }

      // Pin anchor p0
      nodes[0].x = nodes[0].restX;
      nodes[0].y = nodes[0].restY;

      // Pin tip p6 to pointer when grabbed
      if (isGrabbed) {
        const tip = nodes[count - 1];
        tip.x = pointerX;
        tip.y = pointerY;
      }

      // Solve distance constraints (allow slight elastic stretch when grabbed)
      const stretchAllowance = isGrabbed ? 1.38 : 1.02;
      const maxSegLen = fiber.segmentLength * stretchAllowance;

      for (let iter = 0; iter < CONSTRAINT_ITERATIONS; iter++) {
        nodes[0].x = nodes[0].restX;
        nodes[0].y = nodes[0].restY;
        if (isGrabbed) {
          nodes[count - 1].x = pointerX;
          nodes[count - 1].y = pointerY;
        }

        for (let n = 0; n < count - 1; n++) {
          const a = nodes[n];
          const b = nodes[n + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.0001;
          const targetLen = isGrabbed ? Math.min(dist, maxSegLen) : fiber.segmentLength;
          const diff = (dist - targetLen) / dist;

          const aPinned = n === 0;
          const bPinned = isGrabbed && n + 1 === count - 1;

          if (!aPinned && !bPinned) {
            a.x += dx * 0.5 * diff;
            a.y += dy * 0.5 * diff;
            b.x -= dx * 0.5 * diff;
            b.y -= dy * 0.5 * diff;
          } else if (aPinned && !bPinned) {
            b.x -= dx * diff;
            b.y -= dy * diff;
          } else if (!aPinned && bPinned) {
            a.x += dx * diff;
            a.y += dy * diff;
          }
        }
      }
    } else if (fiber.state === 'falling') {
      fiber.fallTime += dt;
      fiber.fallAngle += fiber.spinVel * dt;

      // Subtle air flutter while tumbling down
      const flutterX = Math.sin(fiber.fallTime * 11 + fiber.id) * 28 * dtSq;
      const cosR = Math.cos(fiber.spinVel * dt * 0.25);
      const sinR = Math.sin(fiber.spinVel * dt * 0.25);

      // Compute centroid for gentle tumble spin
      let avgX = 0;
      let avgY = 0;
      for (let n = 0; n < count; n++) {
        avgX += nodes[n].x;
        avgY += nodes[n].y;
      }
      avgX /= count;
      avgY /= count;

      let allBelow = true;
      for (let n = 0; n < count; n++) {
        const node = nodes[n];
        const vx = (node.x - node.oldX) * FALLING_DAMPING;
        const vy = (node.y - node.oldY) * FALLING_DAMPING;
        node.oldX = node.x;
        node.oldY = node.y;

        // Rotate slightly around centroid for tumble
        const rx = node.x - avgX;
        const ry = node.y - avgY;
        const rotX = avgX + rx * cosR - ry * sinR;
        const rotY = avgY + rx * sinR + ry * cosR;

        node.x = rotX + vx + flutterX;
        node.y = rotY + vy + GRAVITY_PX_S2 * dtSq;

        if (node.y < stageHeight + 60) {
          allBelow = false;
        }
      }

      // Preserve fiber length while tumbling
      for (let iter = 0; iter < 3; iter++) {
        for (let n = 0; n < count - 1; n++) {
          const a = nodes[n];
          const b = nodes[n + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy) || 0.0001;
          const diff = (dist - fiber.segmentLength * 0.96) / dist;
          a.x += dx * 0.5 * diff;
          a.y += dy * 0.5 * diff;
          b.x -= dx * 0.5 * diff;
          b.y -= dy * 0.5 * diff;
        }
      }

      // Smooth fade-out over 0.9s
      fiber.alpha = Math.max(0, 1 - Math.max(0, fiber.fallTime - 0.15) / 0.78);
      if (fiber.alpha <= 0.01 || allBelow) {
        fiber.state = 'gone';
        fiber.alpha = 0;
      }
    }
  }

  return sectorChanged;
}

/**
 * Get the visual midpoint of a fiber (node p3) for camera zoom and loupe reticle.
 */
export function getFiberMidpoint(fiber: PithFiber): { x: number; y: number } {
  const mid = fiber.nodes[3] ?? fiber.nodes[0];
  return { x: mid.x, y: mid.y };
}

/**
 * Render a single Verlet pith fiber as a smooth tapered quadratic spline
 * (3.5px at root -> 1.5px at tip, #F5EFE4, soft drop shadow rgba(24,24,27,0.14)).
 */
export function drawPithFiber(
  ctx: CanvasRenderingContext2D,
  fiber: PithFiber,
  isHighlighted = false,
): void {
  if (fiber.state === 'gone' || fiber.alpha <= 0.01) return;

  const nodes = fiber.nodes;
  const count = nodes.length;
  if (count < 3) return;

  ctx.save();
  ctx.globalAlpha = fiber.alpha;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Build midpoint spline segments so each segment tapers smoothly 3.5px -> 1.5px
  const scale = fiber.thicknessScale;

  // Pass 1: Soft contact/drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(24, 24, 27, 0.14)';
  ctx.shadowBlur = 3;
  ctx.shadowOffsetX = 1.2;
  ctx.shadowOffsetY = 2.2;
  ctx.strokeStyle = '#F5EFE4';

  for (let i = 0; i < count - 1; i++) {
    const t = i / (count - 2);
    const width = (3.5 - 2.0 * t) * scale;
    ctx.lineWidth = width;
    ctx.beginPath();

    if (i === 0) {
      const mx = (nodes[0].x + nodes[1].x) * 0.5;
      const my = (nodes[0].y + nodes[1].y) * 0.5;
      ctx.moveTo(nodes[0].x, nodes[0].y);
      ctx.lineTo(mx, my);
    } else if (i === count - 2) {
      const prevMx = (nodes[i - 1].x + nodes[i].x) * 0.5;
      const prevMy = (nodes[i - 1].y + nodes[i].y) * 0.5;
      ctx.moveTo(prevMx, prevMy);
      ctx.quadraticCurveTo(nodes[i].x, nodes[i].y, nodes[i + 1].x, nodes[i + 1].y);
    } else {
      const prevMx = (nodes[i - 1].x + nodes[i].x) * 0.5;
      const prevMy = (nodes[i - 1].y + nodes[i].y) * 0.5;
      const nextMx = (nodes[i].x + nodes[i + 1].x) * 0.5;
      const nextMy = (nodes[i].y + nodes[i + 1].y) * 0.5;
      ctx.moveTo(prevMx, prevMy);
      ctx.quadraticCurveTo(nodes[i].x, nodes[i].y, nextMx, nextMy);
    }
    ctx.stroke();
  }
  ctx.restore();

  // Pass 2: Subtle bright creamy core highlight for 3D cylindrical fiber feel
  ctx.strokeStyle = isHighlighted ? '#FFFDF8' : 'rgba(255, 253, 247, 0.72)';
  ctx.lineWidth = Math.max(0.8, 1.15 * scale);
  ctx.beginPath();
  ctx.moveTo(nodes[0].x, nodes[0].y);
  for (let i = 1; i < count - 1; i++) {
    const mx = (nodes[i].x + nodes[i + 1].x) * 0.5;
    const my = (nodes[i].y + nodes[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(nodes[i].x, nodes[i].y, mx, my);
  }
  ctx.lineTo(nodes[count - 1].x, nodes[count - 1].y);
  ctx.stroke();

  ctx.restore();
}

/**
 * Draw subtle resting white pith wisps on the ceramic table below-right of the fruit.
 */
export function drawTableWisps(
  ctx: CanvasRenderingContext2D,
  wisps: readonly TableWisp[],
  cx: number,
  cy: number,
  fruitRadius: number,
): void {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (let i = 0; i < wisps.length; i++) {
    const w = wisps[i];
    const x0 = cx + w.nx * fruitRadius;
    const y0 = cy + w.ny * fruitRadius;
    const len = w.lengthFactor * fruitRadius;
    const x2 = x0 + Math.cos(w.angle) * len;
    const y2 = y0 + Math.sin(w.angle) * len;
    const perp = w.angle + Math.PI * 0.5;
    const x1 = (x0 + x2) * 0.5 + Math.cos(perp) * len * w.curve;
    const y1 = (y0 + y2) * 0.5 + Math.sin(perp) * len * w.curve;

    ctx.save();
    ctx.globalAlpha = w.alpha;
    ctx.shadowColor = 'rgba(24, 24, 27, 0.14)';
    ctx.shadowBlur = 3;
    ctx.shadowOffsetX = 1;
    ctx.shadowOffsetY = 2;
    ctx.strokeStyle = '#EFE8DB';
    ctx.lineWidth = w.thickness;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(x1, y1, x2, y2);
    ctx.stroke();

    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = 'rgba(255, 253, 248, 0.7)';
    ctx.lineWidth = w.thickness * 0.45;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(x1, y1, x2, y2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
