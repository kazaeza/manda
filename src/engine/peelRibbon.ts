/**
 * Generous 1.85-turn spiral peel curve P(t) + rigid-elastic curved citrus peel shells:
 * - ActivePeelRibbon: 18-node high-bending-stiffness Verlet strip with nonzero C-arch
 *   rest curvature so the peel curls proudly and springs back elastically (zero wet-cloth sag).
 * - Zero pre-touch rag: completely hidden while peeledSpan <= MIN_VISIBLE_PEEL_SPAN (0.008).
 * - DetachedRibbon: rigid-elastic curved C-arch / coiled spiral shell with firm elastic
 *   bounce (restitution 0.42-0.48), impact flex oscillation, damped rotational spring wobble
 *   on the linen table, 3mm inner white pith rim, outer dimpled zest, and arched bridge shadow.
 */

export const SPIRAL_TURNS = 1.85;
export const VERLET_NODE_COUNT = 18;
export const RIBBON_QUAD_COUNT = VERLET_NODE_COUNT - 1;
export const MIN_VISIBLE_PEEL_SPAN = 0.008;

export interface SpiralSample {
  x: number;
  y: number;
  /** Unit tangent along increasing t. */
  tx: number;
  ty: number;
  /** Unit outward normal (perpendicular to tangent). */
  nx: number;
  ny: number;
  /** Magnitude |dP/dt| in CSS px per unit t. */
  speedPerT: number;
}

export interface RibbonTextures {
  outerImg: HTMLImageElement | null;
  innerImg: HTMLImageElement | null;
  outerPattern: CanvasPattern | null;
  innerPattern: CanvasPattern | null;
}

export interface RibbonPoint {
  x: number;
  y: number;
}

export interface VerletNode {
  x: number;
  y: number;
  oldX: number;
  oldY: number;
}

export interface DeskLayout {
  fruitCenterX: number;
  fruitCenterY: number;
  fruitRadius: number;
  stageWidth: number;
  stageHeight: number;
}

export interface DetachedRibbon {
  nodes: VerletNode[];
  localSpine: RibbonPoint[];
  halfWidths: number[];
  curlPhases: number[];
  segLen: number;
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
  idealCurl: boolean;
  /** Direction vector used to glide off stage edges during Phase 1 -> Phase 2 outro. */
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
 * Smooth 1.85-turn generous parametric spiral P(t), t in [0..1].
 * Starts cleanly near the top crown (r = 0.08 -> 1.0, offsetY = -0.08 -> 0)
 * so the very first sweep clears the crown evenly with ZERO heart-shaped V notch.
 */
export function evaluateSpiral(
  rawT: number,
  cx: number,
  cy: number,
  fruitRadius: number,
): SpiralSample {
  const t = clamp(rawT, 0, 1);
  const startAngle = -Math.PI * 0.3; // Upper-right crown
  const totalAngle = SPIRAL_TURNS * Math.PI * 2;
  const theta = startAngle + t * totalAngle;

  const offsetY = -fruitRadius * 0.08 * (1 - t);
  const r = fruitRadius * (0.08 + 0.92 * t);
  const rx = r;
  const ry = r * 0.92;

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const x = cx + cosT * rx;
  const y = cy + offsetY + sinT * ry;

  // Analytic derivative dP/dt
  const drdt = fruitRadius * 0.92;
  const dOffsetYdt = fruitRadius * 0.08;
  const dxdt = drdt * cosT - rx * sinT * totalAngle;
  const dydt = dOffsetYdt + drdt * 0.92 * sinT + ry * cosT * totalAngle;

  const speedPerT = Math.hypot(dxdt, dydt) || 1;
  const tx = dxdt / speedPerT;
  const ty = dydt / speedPerT;
  const nx = -ty;
  const ny = tx;

  return { x, y, tx, ty, nx, ny, speedPerT };
}

/**
 * Returns the smooth total arc length of the full 1.85-turn spiral in CSS pixels.
 * Used to normalize pointer drag progression evenly without center-singularity spikes.
 */
export function getTotalSpiralArcLength(fruitRadius: number): number {
  const steps = 64;
  let total = 0;
  let prev = evaluateSpiral(0, 0, 0, fruitRadius);
  for (let i = 1; i <= steps; i++) {
    const cur = evaluateSpiral(i / steps, 0, 0, fruitRadius);
    total += Math.hypot(cur.x - prev.x, cur.y - prev.y);
    prev = cur;
  }
  return Math.max(120, total);
}

/**
 * Generates an SVG path `d` attribute for the remaining dashed spiral guide [fromT..1].
 */
export function buildRemainingSpiralSvgPath(
  fromT: number,
  cx: number,
  cy: number,
  fruitRadius: number,
  samples = 88,
): string {
  const startT = clamp(fromT, 0, 1);
  if (startT >= 0.992) return '';

  const span = 1 - startT;
  const count = Math.max(8, Math.ceil(samples * span));
  let d = '';

  for (let i = 0; i <= count; i++) {
    const t = startT + (span * i) / count;
    const pt = evaluateSpiral(t, cx, cy, fruitRadius);
    const cmd = i === 0 ? 'M' : 'L';
    d += `${cmd}${pt.x.toFixed(1)} ${pt.y.toFixed(1)} `;
  }

  return d.trim();
}

/**
 * Computes distance from point (px, py) to line segment (ax, ay)-(bx, by).
 */
function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-4) return Math.hypot(px - ax, py - ay);
  const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

/**
 * Projects a DetachedRibbon's rigid-elastic local curved spine into world nodes.
 */
function projectDetachedNodes(r: DetachedRibbon): void {
  const cosA = Math.cos(r.angle);
  const sinA = Math.sin(r.angle);
  // Elastic C-arch flex: positive flex slightly widens/flattens arch on impact, then springs back
  const scaleX = 1 + clamp(r.flex, -0.35, 0.35) * 0.24;
  const scaleY = 1 - clamp(r.flex, -0.35, 0.35) * 0.3;

  for (let i = 0; i < r.localSpine.length; i++) {
    const lx = r.localSpine[i].x * scaleX;
    const ly = r.localSpine[i].y * scaleY;
    const wx = r.cx + lx * cosA - ly * sinA;
    const wy = r.cy + lx * sinA + ly * cosA;
    const node = r.nodes[i];
    node.oldX = node.x;
    node.oldY = node.y;
    node.x = wx;
    node.y = wy;
  }
}

/**
 * Live 18-node springy rigid-elastic peel ribbon:
 * - Strictly hidden when peeledSpan <= MIN_VISIBLE_PEEL_SPAN (0.008) — ZERO pre-touch rag!
 * - High angular bending stiffness + proud C-arch rest curvature so the orange rind
 *   curls firmly away from the tear crease and springs back elastically when tugged/released.
 */
export class ActivePeelRibbon {
  public readonly nodes: VerletNode[] = Array.from(
    { length: VERLET_NODE_COUNT },
    () => ({ x: 0, y: 0, oldX: 0, oldY: 0 }),
  );
  public readonly halfWidths: number[] = new Array(VERLET_NODE_COUNT).fill(14);
  public readonly curlPhases: number[] = new Array(VERLET_NODE_COUNT).fill(1);

  private initialized = false;
  private hidden = true;
  private peeledSpan = 0;
  private segLen = 1.6;
  private curlDir = 1;
  private phaseTime = 0;

  public reset(hide = true): void {
    this.initialized = false;
    this.hidden = hide;
    this.peeledSpan = 0;
    this.segLen = 1.6;
    this.curlDir = 1;
  }

  public isActive(): boolean {
    return this.initialized && !this.hidden && this.peeledSpan > MIN_VISIBLE_PEEL_SPAN;
  }

  /**
   * Initializes the 18-node springy C-arch strip cleanly at the tear crease P(t)
   * once actual peeling exceeds MIN_VISIBLE_PEEL_SPAN.
   */
  public initTabAt(anchor: SpiralSample, fruitRadius: number, initialSpan = 0.012): void {
    const effectiveSpan = Math.max(0, initialSpan - MIN_VISIBLE_PEEL_SPAN);
    const startLen = clamp(16 + effectiveSpan * fruitRadius * 4.2, 16, fruitRadius * 0.45);
    this.segLen = startLen / (VERLET_NODE_COUNT - 1);
    this.peeledSpan = initialSpan;
    this.hidden = initialSpan <= MIN_VISIBLE_PEEL_SPAN;
    this.initialized = !this.hidden;
    this.curlDir = anchor.tx >= 0 ? 1 : -1;

    // Lift cleanly outward and slightly away from the tear tangent
    let dirX = -anchor.tx * 0.72 + anchor.nx * 0.68;
    let dirY = -anchor.ty * 0.72 + anchor.ny * 0.68 - 0.08;
    const dLen = Math.hypot(dirX, dirY) || 1;
    dirX /= dLen;
    dirY /= dLen;

    let angle = Math.atan2(dirY, dirX);
    let cx = anchor.x;
    let cy = anchor.y;

    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      this.nodes[i].x = cx;
      this.nodes[i].y = cy;
      this.nodes[i].oldX = cx;
      this.nodes[i].oldY = cy;

      // Proud C-arch rest curvature right from birth
      const u = i / (VERLET_NODE_COUNT - 1);
      angle += this.curlDir * (0.12 + u * 0.07);
      cx += Math.cos(angle) * this.segLen;
      cy += Math.sin(angle) * this.segLen;
    }

    this.updateWidthsAndCurl(fruitRadius);
  }

  /**
   * Hit-tests whether a pointer at (x, y) touches anywhere along the active peel ribbon.
   */
  public hitTest(x: number, y: number, padding = 24): boolean {
    if (!this.isActive()) return false;
    for (let i = 0; i < VERLET_NODE_COUNT - 1; i++) {
      const a = this.nodes[i];
      const b = this.nodes[i + 1];
      const threshold = Math.max(this.halfWidths[i], this.halfWidths[i + 1]) + padding;
      if (distToSegment(x, y, a.x, a.y, b.x, b.y) <= threshold) {
        return true;
      }
    }
    return false;
  }

  public update(params: {
    anchor: SpiralSample;
    pointerX: number;
    pointerY: number;
    isDragging: boolean;
    peeledSpan: number;
    fruitRadius: number;
    dtSec: number;
  }): void {
    const { anchor, pointerX, pointerY, isDragging, peeledSpan, fruitRadius, dtSec } =
      params;

    this.peeledSpan = Math.max(0, peeledSpan);

    // Guarantee ZERO peel strip / rag drawn before real peeling starts (> 0.008)
    if (this.peeledSpan <= MIN_VISIBLE_PEEL_SPAN) {
      this.hidden = true;
      this.initialized = false;
      return;
    }

    const dt = clamp(dtSec, 0.004, 0.025);
    const dt2 = dt * dt;
    this.phaseTime += dt;

    if (!this.initialized || this.hidden) {
      this.initTabAt(anchor, fruitRadius, this.peeledSpan);
    }

    const effectiveSpan = Math.max(0, this.peeledSpan - MIN_VISIBLE_PEEL_SPAN);
    const desiredLen = clamp(
      18 + effectiveSpan * fruitRadius * 4.5,
      18,
      fruitRadius * 2.15,
    );
    const targetSegLen = desiredLen / (VERLET_NODE_COUNT - 1);
    this.segLen += (targetSegLen - this.segLen) * (1 - Math.exp(-16 * dt));

    const spanWeight = clamp(effectiveSpan / 0.14, 0, 1);

    // 1) Pin p[0] strictly at the tear crease P(t)
    const p0 = this.nodes[0];
    p0.oldX = p0.x;
    p0.oldY = p0.y;
    p0.x = anchor.x;
    p0.y = anchor.y;

    // 2) Elastic Verlet integration with moderate gravity (stiff rind resists sagging!)
    const damp = Math.pow(0.05, dt);
    const gravity = 110 + spanWeight * 150;
    const maxStepVel = 22;

    for (let i = 1; i < VERLET_NODE_COUNT; i++) {
      const node = this.nodes[i];
      let vx = (node.x - node.oldX) * damp;
      let vy = (node.y - node.oldY) * damp;

      const vMag = Math.hypot(vx, vy);
      if (vMag > maxStepVel) {
        const s = maxStepVel / vMag;
        vx *= s;
        vy *= s;
      }

      node.oldX = node.x;
      node.oldY = node.y;
      node.x += vx;
      node.y += vy + gravity * dt2;
    }

    // 3) Stiff tear-crease emergence tangent on p[1]
    const liftDirX = -anchor.tx * 0.58 + anchor.nx * 0.72;
    const liftDirY = -anchor.ty * 0.58 + anchor.ny * 0.72 + 0.14;
    const liftLen = Math.hypot(liftDirX, liftDirY) || 1;
    const flowX = liftDirX / liftLen;
    const flowY = liftDirY / liftLen;

    this.curlDir = flowX >= 0 ? 1 : -1;

    // 4) Gentle elastic pull toward pointer (only bends the mid-shell elastically, never collapses it)
    if (isDragging) {
      const pullDx = pointerX - p0.x;
      const pullDy = pointerY - p0.y;
      const pullDist = Math.hypot(pullDx, pullDy);
      if (pullDist > this.segLen * 3.5) {
        const maxPull = desiredLen * 0.84;
        const scale = pullDist > maxPull ? maxPull / pullDist : 1;
        const pullTargetX = p0.x + pullDx * scale - anchor.tx * desiredLen * 0.1;
        const pullTargetY = p0.y + pullDy * scale + desiredLen * 0.14;

        for (let i = 5; i <= 14; i++) {
          const u = (i - 5) / 9;
          const bell = Math.sin(u * Math.PI);
          const grip = bell * (0.065 + 0.055 * spanWeight);
          this.nodes[i].x += (pullTargetX - this.nodes[i].x) * grip;
          this.nodes[i].y += (pullTargetY - this.nodes[i].y) * grip;
        }
      }
    }

    // 5) Iterative rigid-elastic solver: distance + HIGH angular bending stiffness + rest C-arch curvature
    const bendStiffness = isDragging ? 0.34 : 0.48;
    const minSkipDist = this.segLen * 1.62;
    const idleSpring = Math.sin(this.phaseTime * 3.1) * 0.008 * (1 - spanWeight * 0.5);

    for (let iter = 0; iter < 6; iter++) {
      p0.x = anchor.x;
      p0.y = anchor.y;

      // Firm emergence angle at p[1]
      const liftTargetX = p0.x + flowX * this.segLen;
      const liftTargetY = p0.y + flowY * this.segLen;
      this.nodes[1].x += (liftTargetX - this.nodes[1].x) * 0.52;
      this.nodes[1].y += (liftTargetY - this.nodes[1].y) * 0.52;

      // High-stiffness angular bending spring preserving proud C-arch / helical citrus rind curl
      for (let i = 2; i < VERLET_NODE_COUNT; i++) {
        const prev2 = this.nodes[i - 2];
        const prev1 = this.nodes[i - 1];
        const cur = this.nodes[i];

        const prevAngle = Math.atan2(prev1.y - prev2.y, prev1.x - prev2.x);
        const u = i / (VERLET_NODE_COUNT - 1);
        // Nonzero rest curvature: proud arched C-curl tightening gently toward the free tip
        const targetBend =
          this.curlDir * (0.11 + u * (0.08 + 0.04 * spanWeight)) + idleSpring;
        const desiredAngle = prevAngle + targetBend;
        const targetX = prev1.x + Math.cos(desiredAngle) * this.segLen;
        const targetY = prev1.y + Math.sin(desiredAngle) * this.segLen;

        cur.x += (targetX - cur.x) * bendStiffness;
        cur.y += (targetY - cur.y) * bendStiffness;
      }

      // Segment length preservation
      for (let i = 0; i < VERLET_NODE_COUNT - 1; i++) {
        const a = this.nodes[i];
        const b = this.nodes[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.0001;
        const diff = (dist - this.segLen) / dist;

        if (i === 0) {
          b.x -= dx * diff;
          b.y -= dy * diff;
        } else {
          const half = diff * 0.5;
          a.x += dx * half;
          a.y += dy * half;
          b.x -= dx * half;
          b.y -= dy * half;
        }
      }

      // Smooth anti-kink so curvature stays crisp and springy without sharp creases
      for (let i = 0; i < VERLET_NODE_COUNT - 2; i++) {
        const a = this.nodes[i];
        const c = this.nodes[i + 2];
        const dx = c.x - a.x;
        const dy = c.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.0001;
        if (dist < minSkipDist) {
          const push = ((minSkipDist - dist) / dist) * 0.28;
          if (i === 0) {
            c.x += dx * push * 2;
            c.y += dy * push * 2;
          } else {
            a.x -= dx * push;
            a.y -= dy * push;
            c.x += dx * push;
            c.y += dy * push;
          }
        }
      }
    }

    this.updateWidthsAndCurl(fruitRadius);
  }

  private updateWidthsAndCurl(fruitRadius: number): void {
    const effectiveSpan = Math.max(0, this.peeledSpan - MIN_VISIBLE_PEEL_SPAN);
    const spanWeight = clamp(effectiveSpan / 0.14, 0, 1);
    const baseWidth = Math.max(12, fruitRadius * (0.115 + 0.045 * spanWeight));

    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      const u = i / (VERLET_NODE_COUNT - 1);
      const widthEnvelope =
        u < 0.1
          ? 0.74 + (u / 0.1) * 0.26
          : u > 0.84
            ? 1 - ((u - 0.84) / 0.16) * 0.48
            : 1;
      this.halfWidths[i] = baseWidth * widthEnvelope;

      // Show glossy orange zest near tear & crest, curling cleanly to reveal creamy white pith inside
      this.curlPhases[i] = Math.cos(
        u * Math.PI * (0.85 + Math.min(1.15, effectiveSpan * 1.4)) + 0.28,
      );
    }
  }

  /**
   * Converts the live curved peel strip into a rigid-elastic curved shell (`DetachedRibbon`)
   * with proud C-arch / coiled rest geometry, firm elastic bounce, and damped landing wobble.
   */
  public detach(
    layout: DeskLayout,
    idealCurl: boolean,
    slotIndex: number,
  ): DetachedRibbon | null {
    if (!this.isActive()) return null;

    const { fruitCenterX, fruitCenterY, fruitRadius, stageWidth, stageHeight } = layout;

    // Clear linen table margins around the fruit (away from bottom-left stem)
    const marginPatterns: Array<{ xNorm: number; yOffset: number; exitX: number; exitY: number }> = [
      {
        xNorm: fruitCenterX + fruitRadius * 0.96,
        yOffset: fruitRadius * 0.84,
        exitX: 1,
        exitY: 0.45,
      },
      {
        xNorm: fruitCenterX + fruitRadius * 0.66,
        yOffset: fruitRadius * 1.04,
        exitX: 0.8,
        exitY: 1,
      },
      {
        xNorm: fruitCenterX + fruitRadius * 1.04,
        yOffset: fruitRadius * 0.42,
        exitX: 1,
        exitY: 0.2,
      },
      {
        xNorm: fruitCenterX + fruitRadius * 0.34,
        yOffset: fruitRadius * 1.1,
        exitX: 0.5,
        exitY: 1,
      },
      {
        xNorm: fruitCenterX - fruitRadius * 1.04,
        yOffset: fruitRadius * 0.2,
        exitX: -1,
        exitY: 0.1,
      },
    ];

    const slot = marginPatterns[slotIndex % marginPatterns.length];
    const targetDeskX = clamp(
      slot.xNorm + (Math.random() - 0.5) * 14,
      44,
      stageWidth - 44,
    );
    const settleY = clamp(
      fruitCenterY + slot.yOffset + (Math.random() - 0.5) * 10,
      fruitCenterY + fruitRadius * 0.45,
      stageHeight - 18,
    );

    // Compute live centroid and average velocity
    let avgX = 0;
    let avgY = 0;
    let avgVx = 0;
    let avgVy = 0;
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      avgX += this.nodes[i].x;
      avgY += this.nodes[i].y;
      avgVx += (this.nodes[i].x - this.nodes[i].oldX) * 60;
      avgVy += (this.nodes[i].y - this.nodes[i].oldY) * 60;
    }
    avgX /= VERLET_NODE_COUNT;
    avgY /= VERLET_NODE_COUNT;
    avgVx = clamp(avgVx / VERLET_NODE_COUNT, -260, 260);
    avgVy = clamp(avgVy / VERLET_NODE_COUNT, -260, 260);

    // Build a guaranteed proud 3D C-arch / coiled shell spine in local coordinates
    // so every fallen piece stands stiff and arched on the table (NEVER flat cloth!)
    const totalLen = Math.max(46, Math.min(fruitRadius * 1.65, this.segLen * (VERLET_NODE_COUNT - 1)));
    const arcSegLen = totalLen / (VERLET_NODE_COUNT - 1);
    const totalArcRad = idealCurl
      ? Math.PI * 1.45 // Dramatic coiled spiral shell
      : clamp(Math.PI * (0.88 + (totalLen / (fruitRadius * 1.65)) * 0.48), Math.PI * 0.85, Math.PI * 1.38);

    // Construct proud upward-arching bridge/C-shell in local space:
    // Ends point downward toward table (+Y), crest arches proudly upward (-Y)
    const idealLocal: RibbonPoint[] = [];
    const baseRadius = totalLen / Math.max(1.1, totalArcRad);
    const startPhi = Math.PI + (Math.PI - totalArcRad) * 0.5;
    let idealCx = 0;
    let idealCy = 0;
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      const u = i / (VERLET_NODE_COUNT - 1);
      // Slight spiral tightening for idealCurl / long peels so it reads like a real citrus coil
      const radiusScale = idealCurl ? 1 - u * 0.24 : 1 - Math.abs(u - 0.5) * 0.1;
      const phi = startPhi + u * totalArcRad;
      const lx = Math.cos(phi) * baseRadius * radiusScale * this.curlDir;
      const ly = Math.sin(phi) * baseRadius * radiusScale;
      idealLocal.push({ x: lx, y: ly });
      idealCx += lx;
      idealCy += ly;
    }
    idealCx /= VERLET_NODE_COUNT;
    idealCy /= VERLET_NODE_COUNT;
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      idealLocal[i].x -= idealCx;
      idealLocal[i].y -= idealCy;
    }

    // Blend 35% of the live strip's silhouette into the proud arch for natural variety
    const localSpine: RibbonPoint[] = new Array(VERLET_NODE_COUNT);
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      const liveLx = this.nodes[i].x - avgX;
      const liveLy = this.nodes[i].y - avgY;
      localSpine[i] = {
        x: idealLocal[i].x * 0.72 + liveLx * 0.28,
        y: idealLocal[i].y * 0.72 + liveLy * 0.28,
      };
    }

    // Re-center localSpine cleanly
    let lcx = 0;
    let lcy = 0;
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      lcx += localSpine[i].x;
      lcy += localSpine[i].y;
    }
    lcx /= VERLET_NODE_COUNT;
    lcy /= VERLET_NODE_COUNT;
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      localSpine[i].x -= lcx;
      localSpine[i].y -= lcy;
    }

    // Compute natural proud resting angle (slight playful tilt ±0.26 rad so each shell stands like a bridge)
    const restAngle = ((slotIndex % 2 === 0 ? 1 : -1) * (0.08 + (slotIndex % 3) * 0.08));
    const initialAngle = restAngle + (Math.random() - 0.5) * 0.55;

    const tossVx = clamp((targetDeskX - avgX) * 2.4 + avgVx * 0.35, -340, 340);
    const tossVy = clamp(-165 - Math.random() * 75 + avgVy * 0.2, -320, -90);

    const detachedNodes: VerletNode[] = Array.from({ length: VERLET_NODE_COUNT }, () => ({
      x: avgX,
      y: avgY,
      oldX: avgX,
      oldY: avgY,
    }));

    const detached: DetachedRibbon = {
      nodes: detachedNodes,
      localSpine,
      halfWidths: this.halfWidths.map((w) => Math.max(9.5, w * 0.94)),
      curlPhases: [...this.curlPhases],
      segLen: arcSegLen,
      curlDir: this.curlDir,
      cx: avgX,
      cy: avgY,
      vx: tossVx,
      vy: tossVy,
      angle: initialAngle,
      angularVel: this.curlDir * (2.6 + Math.random() * 2.4),
      restAngle,
      flex: 0.08,
      flexVel: -2.2,
      restitution: 0.42 + Math.random() * 0.06, // 0.42..0.48 firm citrus rind bounce
      bounceCount: 0,
      targetDeskX,
      settleY,
      settled: false,
      age: 0,
      idealCurl,
      exitDirX: slot.exitX,
      exitDirY: slot.exitY,
    };

    projectDetachedNodes(detached);
    this.reset(true);
    return detached;
  }

  public render(ctx: CanvasRenderingContext2D, textures: RibbonTextures): void {
    if (!this.isActive()) return;
    renderStripMesh(
      ctx,
      this.nodes,
      this.halfWidths,
      this.curlPhases,
      textures,
      1,
      null,
    );
  }
}

/**
 * Updates detached rigid-elastic curved peel shells:
 * - Tumbles through the air while preserving its proud 3D C-arch / spiral curvature.
 * - Bounces firmly (restitution 0.42-0.48) off the linen table with visible elastic flex.
 * - Settles with a damped rotational spring wobble so each peel stands proud as stiff orange rind.
 */
export function updateDetachedRibbons(
  ribbons: DetachedRibbon[],
  layout: DeskLayout,
  dtSec: number,
): void {
  const dt = clamp(dtSec, 0.004, 0.025);
  const gravity = 1120;
  const { fruitCenterX, fruitCenterY, fruitRadius, stageWidth, stageHeight } = layout;
  const exclusionRadius = fruitRadius * 1.08;

  for (let rIdx = 0; rIdx < ribbons.length; rIdx++) {
    const r = ribbons[rIdx];
    r.age += dt;
    if (r.settled) continue;

    // 1) Gentle horizontal guidance toward assigned desk margin while airborne
    if (r.bounceCount === 0) {
      const guideAx = clamp((r.targetDeskX - r.cx) * 4.2, -420, 420);
      r.vx += guideAx * dt;
    }

    // 2) Integrate rigid-body translation & rotation
    r.vy += gravity * dt;
    const airDrag = Math.exp(-0.9 * dt);
    r.vx *= airDrag;
    r.cx += r.vx * dt;
    r.cy += r.vy * dt;
    r.angle += r.angularVel * dt;
    r.angularVel *= Math.exp(-1.8 * dt);

    // 3) Elastic C-arch flex spring (crisp citrus rind "boing" on impact!)
    const flexAcc = -240 * r.flex - 11.5 * r.flexVel;
    r.flexVel += flexAcc * dt;
    r.flex = clamp(r.flex + r.flexVel * dt, -0.32, 0.32);

    // 4) Keep clear of center fruit disc so fallen peels rest in table margins
    const fdx = r.cx - fruitCenterX;
    const fdy = r.cy - fruitCenterY;
    const fDist = Math.hypot(fdx, fdy);
    if (fDist < exclusionRadius && fDist > 0.1) {
      const push = exclusionRadius - fDist;
      const nx = fdx / fDist;
      const ny = fdy / fDist;
      r.cx += nx * push * 0.45;
      r.cy += ny * push * 0.45;
      if (r.vx * nx + r.vy * ny < 0) {
        r.vx += nx * 120 * dt;
      }
    }

    // 5) Stage horizontal margins
    const marginX = 32;
    if (r.cx < marginX) {
      r.cx = marginX;
      r.vx = Math.abs(r.vx) * 0.45;
      r.angularVel *= -0.6;
    } else if (r.cx > stageWidth - marginX) {
      r.cx = stageWidth - marginX;
      r.vx = -Math.abs(r.vx) * 0.45;
      r.angularVel *= -0.6;
    }

    // Project curved shell into world space to find lowest rim contact point
    projectDetachedNodes(r);

    let maxY = -Infinity;
    let contactX = r.cx;
    for (let i = 0; i < r.nodes.length; i++) {
      const bottomY = r.nodes[i].y + r.halfWidths[i] * 0.45;
      if (bottomY > maxY) {
        maxY = bottomY;
        contactX = r.nodes[i].x;
      }
    }

    const floorY = Math.min(stageHeight - 14, r.settleY);
    if (maxY >= floorY) {
      // Lift shell cleanly onto table surface (never sinks or flattens!)
      r.cy -= maxY - floorY;

      if (r.vy > 42) {
        // Firm elastic bounce (restitution 0.42..0.48) + springy arch flex + rocking torque
        const impactSpeed = r.vy;
        r.vy = -impactSpeed * r.restitution;
        r.vx *= 0.72;

        const contactOffset = contactX - r.cx;
        r.angularVel = clamp(
          r.angularVel * 0.55 - contactOffset * 0.095,
          -7.5,
          7.5,
        );
        // Compress C-arch slightly on impact so it visibly springs back
        r.flexVel += clamp(impactSpeed * 0.011, 1.4, 5.8);
        r.bounceCount += 1;
      } else {
        // Resting on linen table: damped rotational spring wobble toward proud restAngle!
        r.vy = 0;
        r.vx *= Math.exp(-10 * dt);

        const angleErr = wrapAngle(r.restAngle - r.angle);
        const rotSpringAcc = angleErr * 58 - r.angularVel * 5.4;
        r.angularVel += rotSpringAcc * dt;
      }

      // Re-project after floor clamp so rendered rim touches floorY cleanly
      projectDetachedNodes(r);
    }

    // Settle once bounces, rocking wobble, and elastic flex have damped out
    const angleErr = Math.abs(wrapAngle(r.restAngle - r.angle));
    if (
      (r.age > 0.65 &&
        r.bounceCount >= 1 &&
        Math.abs(r.vy) < 4 &&
        Math.abs(r.vx) < 8 &&
        Math.abs(r.angularVel) < 0.08 &&
        angleErr < 0.04 &&
        Math.abs(r.flex) < 0.015 &&
        Math.abs(r.flexVel) < 0.08) ||
      r.age > 3.2
    ) {
      r.settled = true;
    }
  }
}

/**
 * Renders all detached rigid-elastic peel shells resting/bouncing on the linen table.
 * Supports `outroGlideT` in [0..1] to smoothly glide peels outward off the stage
 * edges during the Phase 1 -> Phase 2 outro.
 */
export function renderDetachedRibbons(
  ctx: CanvasRenderingContext2D,
  ribbons: DetachedRibbon[],
  textures: RibbonTextures,
  outroGlideT = 0,
): void {
  const glide = clamp(outroGlideT, 0, 1);
  const easedGlide = glide * glide * (3 - 2 * glide);
  const opacity = 0.98 * (1 - easedGlide);
  if (opacity <= 0.01) return;

  for (let i = 0; i < ribbons.length; i++) {
    const r = ribbons[i];
    ctx.save();
    if (easedGlide > 0.001) {
      ctx.translate(r.exitDirX * easedGlide * 135, r.exitDirY * easedGlide * 95);
    }
    renderStripMesh(
      ctx,
      r.nodes,
      r.halfWidths,
      r.curlPhases,
      textures,
      opacity,
      r.settleY,
    );
    ctx.restore();
  }
}

interface SmoothSample {
  x: number;
  y: number;
  hw: number;
  phase: number;
}

/**
 * Runs 1 pass of Chaikin corner-cutting smoothing, preserving endpoints cleanly.
 */
function chaikinPass(pts: SmoothSample[]): SmoothSample[] {
  const len = pts.length;
  if (len < 3) return pts;

  const out: SmoothSample[] = [pts[0]];
  for (let i = 0; i < len - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (i > 0) {
      out.push({
        x: a.x * 0.75 + b.x * 0.25,
        y: a.y * 0.75 + b.y * 0.25,
        hw: a.hw * 0.75 + b.hw * 0.25,
        phase: a.phase * 0.75 + b.phase * 0.25,
      });
    }
    if (i < len - 2) {
      out.push({
        x: a.x * 0.25 + b.x * 0.75,
        y: a.y * 0.25 + b.y * 0.75,
        hw: a.hw * 0.25 + b.hw * 0.75,
        phase: a.phase * 0.25 + b.phase * 0.75,
      });
    }
  }
  out.push(pts[len - 1]);
  return out;
}

/**
 * Traces a single continuous closed polygon for ribbon slice [startIdx..endIdx].
 */
function traceRibbonSubPath(
  ctx: CanvasRenderingContext2D,
  leftX: Float32Array,
  leftY: Float32Array,
  rightX: Float32Array,
  rightY: Float32Array,
  startIdx: number,
  endIdx: number,
  offsetX = 0,
  offsetY = 0,
): void {
  ctx.beginPath();
  ctx.moveTo(leftX[startIdx] + offsetX, leftY[startIdx] + offsetY);
  for (let i = startIdx + 1; i <= endIdx; i++) {
    ctx.lineTo(leftX[i] + offsetX, leftY[i] + offsetY);
  }
  for (let i = endIdx; i >= startIdx; i--) {
    ctx.lineTo(rightX[i] + offsetX, rightY[i] + offsetY);
  }
  ctx.closePath();
}

/**
 * Core Chaikin-smoothed continuous strip renderer with 3mm physical peel thickness:
 * - Soft ambient shadow underneath arched detached peel bridges so each piece stands proud in 3D.
 * - Crisp 3mm `#F5EFE4` inner white pith rim thickness (`peel_texture_inner.webp`) +
 *   outer dimpled zest (`peel_texture_outer.webp`) + cylindrical specular highlight.
 */
function renderStripMesh(
  ctx: CanvasRenderingContext2D,
  spine: readonly RibbonPoint[],
  halfWidths: readonly number[],
  curlPhases: readonly number[],
  textures: RibbonTextures,
  opacity: number,
  tableShadowY: number | null,
): void {
  if (spine.length < 2) return;

  // Build base sample array and run 2 passes of Chaikin corner-cutting smoothing
  let samples: SmoothSample[] = new Array(spine.length);
  for (let i = 0; i < spine.length; i++) {
    samples[i] = {
      x: spine[i].x,
      y: spine[i].y,
      hw: halfWidths[i],
      phase: curlPhases[i],
    };
  }
  samples = chaikinPass(chaikinPass(samples));

  const count = samples.length;
  const n = count - 1;
  if (n < 1) return;

  const leftX = new Float32Array(count);
  const leftY = new Float32Array(count);
  const rightX = new Float32Array(count);
  const rightY = new Float32Array(count);

  let prevNormalAngle = 0;
  for (let i = 0; i < count; i++) {
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(n, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy);

    let normalAngle = len > 1e-3 ? Math.atan2(dx, -dy) : prevNormalAngle;
    if (i > 0) {
      let delta = normalAngle - prevNormalAngle;
      while (delta > Math.PI) delta -= Math.PI * 2;
      while (delta < -Math.PI) delta += Math.PI * 2;
      const maxAngleStep = 0.16;
      normalAngle = prevNormalAngle + clamp(delta, -maxAngleStep, maxAngleStep);
    }
    prevNormalAngle = normalAngle;

    const nx = Math.cos(normalAngle);
    const ny = Math.sin(normalAngle);

    const twistScale = 0.46 + 0.54 * Math.abs(samples[i].phase);
    let hw = samples[i].hw * twistScale;

    // Prevent concave inner-edge inversion by clamping hw below local radius of curvature
    if (i > 0 && i < n) {
      const segDx = samples[i].x - samples[i - 1].x;
      const segDy = samples[i].y - samples[i - 1].y;
      const segLen = Math.hypot(segDx, segDy);
      const nextDx = samples[i + 1].x - samples[i].x;
      const nextDy = samples[i + 1].y - samples[i].y;
      const nextLen = Math.hypot(nextDx, nextDy);
      if (segLen > 0.2 && nextLen > 0.2) {
        const dot = clamp((segDx * nextDx + segDy * nextDy) / (segLen * nextLen), -1, 1);
        const turnAngle = Math.acos(dot);
        if (turnAngle > 0.04) {
          const maxSafeHw = (Math.min(segLen, nextLen) / turnAngle) * 0.82;
          hw = Math.min(hw, Math.max(4, maxSafeHw));
        }
      }
    }

    leftX[i] = samples[i].x + nx * hw;
    leftY[i] = samples[i].y + ny * hw;
    rightX[i] = samples[i].x - nx * hw;
    rightY[i] = samples[i].y - ny * hw;
  }

  ctx.save();
  ctx.globalAlpha = opacity;

  // Pass 1: Grounded ambient bridge shadow on the linen table (detached shells) OR warm peel drop shadow
  if (tableShadowY !== null) {
    let minX = Infinity;
    let maxX = -Infinity;
    let maxLift = 0;
    for (let i = 0; i < count; i++) {
      if (samples[i].x < minX) minX = samples[i].x;
      if (samples[i].x > maxX) maxX = samples[i].x;
      const lift = Math.max(0, tableShadowY - samples[i].y);
      if (lift > maxLift) maxLift = lift;
    }
    const bridgeCx = (minX + maxX) * 0.5;
    const bridgeHalfW = Math.max(14, (maxX - minX) * 0.54);
    const heightFade = clamp(1 - maxLift / 160, 0.28, 1);

    // Soft ambient shadow underneath the arched bridge
    ctx.save();
    const ambGrad = ctx.createRadialGradient(
      bridgeCx,
      tableShadowY - 1,
      bridgeHalfW * 0.12,
      bridgeCx,
      tableShadowY - 1,
      bridgeHalfW * 1.15,
    );
    ambGrad.addColorStop(0, `rgba(28, 14, 4, ${(0.24 * heightFade).toFixed(3)})`);
    ambGrad.addColorStop(0.62, `rgba(28, 14, 4, ${(0.12 * heightFade).toFixed(3)})`);
    ambGrad.addColorStop(1, 'rgba(28, 14, 4, 0)');
    ctx.translate(bridgeCx, tableShadowY - 1);
    ctx.scale(1, 0.28);
    ctx.beginPath();
    ctx.arc(0, 0, bridgeHalfW * 1.15, 0, Math.PI * 2);
    ctx.fillStyle = ambGrad;
    ctx.fill();
    ctx.restore();

    // Subtle cast shadow tracking the arched rim itself
    ctx.save();
    traceRibbonSubPath(ctx, leftX, leftY, rightX, rightY, 0, n, 2, 6.5);
    ctx.fillStyle = `rgba(36, 14, 0, ${(0.16 * heightFade).toFixed(3)})`;
    ctx.filter = 'blur(3px)';
    ctx.fill();
    ctx.restore();
  } else {
    ctx.save();
    traceRibbonSubPath(ctx, leftX, leftY, rightX, rightY, 0, n, 1.5, 7);
    ctx.fillStyle = 'rgba(36, 14, 0, 0.22)';
    ctx.filter = 'blur(3.5px)';
    ctx.fill();
    ctx.restore();
  }

  // Pass 2: Crisp 3mm physical creamy #F5EFE4 spongy pith cross-section thickness under the strip
  ctx.save();
  traceRibbonSubPath(ctx, leftX, leftY, rightX, rightY, 0, n, 1.3, 2.8);
  ctx.fillStyle = '#E8DEC9';
  ctx.fill();
  ctx.strokeStyle = '#F5EFE4';
  ctx.lineWidth = 3.0;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();

  // Pass 3: Group contiguous outer (dimpled orange zest) vs inner (creamy white pith) runs
  const runs: Array<{ start: number; end: number; isOuter: boolean }> = [];
  let runStart = 0;
  let runOuter = samples[0].phase >= 0;

  for (let i = 1; i <= n; i++) {
    const isOuter = samples[i].phase >= 0;
    if (isOuter !== runOuter) {
      runs.push({ start: runStart, end: i, isOuter: runOuter });
      runStart = i;
      runOuter = isOuter;
    }
  }
  runs.push({ start: runStart, end: n, isOuter: runOuter });

  for (let rIdx = runs.length - 1; rIdx >= 0; rIdx--) {
    const run = runs[rIdx];
    if (run.end <= run.start) continue;

    const mid = Math.floor((run.start + run.end) * 0.5);
    const midNext = Math.min(n, mid + 1);
    const segDx = samples[midNext].x - samples[mid].x;
    const segDy = samples[midNext].y - samples[mid].y;
    const angleRad = Math.atan2(segDy, segDx);

    ctx.save();
    traceRibbonSubPath(ctx, leftX, leftY, rightX, rightY, run.start, run.end);

    const pattern = run.isOuter ? textures.outerPattern : textures.innerPattern;
    if (pattern) {
      if (typeof DOMMatrix !== 'undefined' && pattern.setTransform) {
        const m = new DOMMatrix()
          .translate(samples[run.start].x, samples[run.start].y)
          .rotate((angleRad * 180) / Math.PI)
          .scale(0.32, 0.32);
        pattern.setTransform(m);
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

    // Crisp 3D cylindrical volume + glossy citrus rind crest highlight
    const volGrad = ctx.createLinearGradient(
      leftX[mid],
      leftY[mid],
      rightX[mid],
      rightY[mid],
    );
    if (run.isOuter) {
      volGrad.addColorStop(0, 'rgba(255, 244, 210, 0.24)');
      volGrad.addColorStop(0.45, 'rgba(255, 160, 60, 0.0)');
      volGrad.addColorStop(1, 'rgba(95, 28, 0, 0.26)');
    } else {
      volGrad.addColorStop(0, 'rgba(255, 252, 245, 0.22)');
      volGrad.addColorStop(0.55, 'rgba(245, 239, 228, 0.0)');
      volGrad.addColorStop(1, 'rgba(128, 102, 72, 0.24)');
    }
    ctx.fillStyle = volGrad;
    ctx.fill();
    ctx.restore();
  }

  // Pass 4: Crisp continuous 3mm #F5EFE4 inner white pith rim outline (zero internal seams)
  ctx.save();
  ctx.strokeStyle = 'rgba(245, 239, 228, 0.96)';
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  ctx.beginPath();
  ctx.moveTo(leftX[0], leftY[0]);
  for (let i = 1; i <= n; i++) {
    ctx.lineTo(leftX[i], leftY[i]);
  }
  ctx.lineTo(rightX[n], rightY[n]);
  for (let i = n - 1; i >= 0; i--) {
    ctx.lineTo(rightX[i], rightY[i]);
  }
  ctx.stroke();
  ctx.restore();

  ctx.restore();
}
