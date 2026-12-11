/**
 * Generous 1.85-turn spiral peel curve P(t) + real 18-node Verlet elastic peel ribbon
 * with Chaikin-smoothed continuous face rendering (zero bowties/zig-zags),
 * helical curl-back spring memory, 3mm physical thickness, and free-falling
 * Verlet desk-pile curls.
 */

export const SPIRAL_TURNS = 1.85;
export const VERLET_NODE_COUNT = 18;
export const RIBBON_QUAD_COUNT = VERLET_NODE_COUNT - 1;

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
  halfWidths: number[];
  curlPhases: number[];
  segLen: number;
  curlDir: number;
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
 * Live 18-node Verlet physics peel ribbon:
 * - p[0] pinned strictly at the tear crease P(t).
 * - p[1..17] simulated with Verlet velocity, gravity, gentle helical curl-back
 *   spring memory (wide graceful C-curl), and elastic pull toward pointer while dragging.
 * - Always displays a visible, inviting pre-lifted peel tab right at P(t)
 *   even at peeledSpan = 0 (start of peeling or right after a mid-peel break).
 */
export class ActivePeelRibbon {
  public readonly nodes: VerletNode[] = Array.from(
    { length: VERLET_NODE_COUNT },
    () => ({ x: 0, y: 0, oldX: 0, oldY: 0 }),
  );
  public readonly halfWidths: number[] = new Array(VERLET_NODE_COUNT).fill(14);
  public readonly curlPhases: number[] = new Array(VERLET_NODE_COUNT).fill(1);

  private initialized = false;
  private hidden = false;
  private peeledSpan = 0;
  private segLen = 2.6;
  private curlDir = 1;
  private phaseTime = 0;

  public reset(hide = false): void {
    this.initialized = false;
    this.hidden = hide;
    this.peeledSpan = 0;
    this.segLen = 2.6;
    this.curlDir = 1;
  }

  public isActive(): boolean {
    return this.initialized && !this.hidden;
  }

  /**
   * Initializes the 18-node Verlet chain as a crisp, inviting pre-lifted peel tab
   * curled gently away from the tear crease P(t).
   */
  public initTabAt(anchor: SpiralSample, fruitRadius: number): void {
    const tabLen = Math.max(38, fruitRadius * 0.34);
    this.segLen = tabLen / (VERLET_NODE_COUNT - 1);
    this.peeledSpan = 0;
    this.hidden = false;
    this.initialized = true;
    this.curlDir = anchor.tx >= 0 ? 1 : -1;

    // Base lift-off direction: backward along -tangent + gentle outward lift
    let dirX = -anchor.tx * 0.85 + anchor.nx * 0.42;
    let dirY = -anchor.ty * 0.85 + anchor.ny * 0.42 - 0.1;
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

      // Gentle graceful C-curl for the pre-lifted tab (0.04..0.07 rad/node)
      angle += this.curlDir * (0.04 + (i / VERLET_NODE_COUNT) * 0.03);
      cx += Math.cos(angle) * this.segLen;
      cy += Math.sin(angle) * this.segLen;
    }

    this.updateWidthsAndCurl(fruitRadius);
  }

  /**
   * Hit-tests whether a pointer at (x, y) touches anywhere along the active
   * hanging Verlet peel ribbon (or its pre-lifted tab).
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

    if (this.hidden) return;

    const dt = clamp(dtSec, 0.004, 0.025);
    const dt2 = dt * dt;
    this.phaseTime += dt;
    this.peeledSpan = Math.max(0, peeledSpan);

    if (!this.initialized) {
      this.initTabAt(anchor, fruitRadius);
    }

    // Generous, looser ribbon length so the strip sweeps in a wide graceful arc
    const tabLen = Math.max(38, fruitRadius * 0.34);
    const desiredLen = clamp(
      tabLen + this.peeledSpan * fruitRadius * 4.8,
      38,
      fruitRadius * 2.2,
    );
    const targetSegLen = desiredLen / (VERLET_NODE_COUNT - 1);
    this.segLen += (targetSegLen - this.segLen) * (1 - Math.exp(-14 * dt));

    const spanWeight = clamp(this.peeledSpan / 0.14, 0, 1);

    // 1) Pin p[0] strictly at the tear crease P(t)
    const p0 = this.nodes[0];
    p0.oldX = p0.x;
    p0.oldY = p0.y;
    p0.x = anchor.x;
    p0.y = anchor.y;

    // 2) Verlet integration for p[1..17] with smooth velocity damping & gravity
    const damp = Math.pow(0.03, dt);
    const gravity = 60 + spanWeight * 620;
    const maxStepVel = 24;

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

    // 3) Tear-crease peel lift-off force on p[1]: ALWAYS peel outward & downward away from tear crease
    const liftDirX = -anchor.tx * 0.6 + anchor.nx * 0.55;
    const liftDirY = -anchor.ty * 0.6 + anchor.ny * 0.55 + 0.35;
    const liftLen = Math.hypot(liftDirX, liftDirY) || 1;
    const liftTargetX = p0.x + (liftDirX / liftLen) * this.segLen;
    const liftTargetY = p0.y + (liftDirY / liftLen) * this.segLen;
    const liftBlend = isDragging ? 0.38 : 0.45;
    this.nodes[1].x += (liftTargetX - this.nodes[1].x) * liftBlend;
    this.nodes[1].y += (liftTargetY - this.nodes[1].y) * liftBlend;

    // Orient gentle curl outward/downward so the strip flows as an open S/J-ribbon
    // trailing gracefully below the tear point (never looping back onto p[0])
    const desiredCurlDir = liftDirX >= 0 ? 1 : -1;
    this.curlDir = desiredCurlDir;

    // 4) Gentle helical curl-back spring memory on p[2..17] (±0.05..0.08 rad/node)
    const curlStiffness = isDragging ? 0.13 : 0.2;
    const idleBreathe = Math.sin(this.phaseTime * 2.2) * 0.01 * (1 - spanWeight * 0.6);

    for (let i = 2; i < VERLET_NODE_COUNT; i++) {
      const prev2 = this.nodes[i - 2];
      const prev1 = this.nodes[i - 1];
      const cur = this.nodes[i];

      const dx = prev1.x - prev2.x;
      const dy = prev1.y - prev2.y;
      const prevAngle = Math.atan2(dy, dx);
      const u = i / (VERLET_NODE_COUNT - 1);

      // Open S/J-curve: gentle outward bend on upper strip, soft J-curl near tip
      const targetBend =
        this.curlDir * (0.05 + u * 0.03 * (0.5 + 0.5 * spanWeight)) + idleBreathe;
      const desiredAngle = prevAngle + targetBend;
      const targetX = prev1.x + Math.cos(desiredAngle) * this.segLen;
      const targetY = prev1.y + Math.sin(desiredAngle) * this.segLen;

      cur.x += (targetX - cur.x) * curlStiffness;
      cur.y += (targetY - cur.y) * curlStiffness;
    }

    // 5) Elastic pull toward pointer while dragging:
    // ONLY pull nodes[6..15] gently toward a point offset below & behind the pointer,
    // and only when pullDist > 3.5 * segLen — NEVER pull nodes[2..5] back toward p[0]!
    if (isDragging) {
      const pullDx = pointerX - p0.x;
      const pullDy = pointerY - p0.y;
      const pullDist = Math.hypot(pullDx, pullDy);
      if (pullDist > this.segLen * 3.5) {
        const maxPull = desiredLen * 0.88;
        const scale = pullDist > maxPull ? maxPull / pullDist : 1;
        const pullTargetX = p0.x + pullDx * scale - anchor.tx * desiredLen * 0.12;
        const pullTargetY = p0.y + pullDy * scale + desiredLen * 0.22;

        for (let i = 6; i <= 15; i++) {
          const u = (i - 6) / 9;
          const bell = Math.sin(u * Math.PI);
          const grip = bell * (0.08 + 0.07 * spanWeight);
          this.nodes[i].x += (pullTargetX - this.nodes[i].x) * grip;
          this.nodes[i].y += (pullTargetY - this.nodes[i].y) * grip;
        }
      }
    }

    // 6) Distance, anti-kink & outward anti-knot repulsion (7 iterations)
    const minSkipDist = this.segLen * 1.72;
    const minFlowSpacing = this.segLen * 0.7;
    for (let iter = 0; iter < 7; iter++) {
      p0.x = anchor.x;
      p0.y = anchor.y;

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

      // Strong anti-kink constraint keeps curvature smooth and prevents zig-zags
      for (let i = 0; i < VERLET_NODE_COUNT - 2; i++) {
        const a = this.nodes[i];
        const c = this.nodes[i + 2];
        const dx = c.x - a.x;
        const dy = c.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.0001;
        if (dist < minSkipDist) {
          const push = ((minSkipDist - dist) / dist) * 0.34;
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

      // Subtle outward repulsion for nodes[3..17] so consecutive points keep >= 0.7*segLen
      // flow spacing and never bunch into a tight loop near p[0]
      if (iter >= 5) {
        const flowX = liftDirX / liftLen;
        const flowY = liftDirY / liftLen;
        for (let i = 3; i < VERLET_NODE_COUNT; i++) {
          const cur = this.nodes[i];
          const prev = this.nodes[i - 1];
          const fdx = cur.x - p0.x;
          const fdy = cur.y - p0.y;
          const distFromPin = Math.hypot(fdx, fdy);
          const minPinDist = Math.min(i * minFlowSpacing, this.segLen * 4.2);
          if (distFromPin < minPinDist) {
            const pushLen = (minPinDist - distFromPin) * 0.35;
            if (distFromPin > 0.5) {
              cur.x += (fdx / distFromPin) * pushLen;
              cur.y += (fdy / distFromPin) * pushLen;
            } else {
              cur.x += flowX * pushLen;
              cur.y += flowY * pushLen;
            }
          }

          // Keep trailing nodes progressing cleanly away from earlier nodes (zero knots)
          const stepDx = cur.x - prev.x;
          const stepDy = cur.y - prev.y;
          const stepLen = Math.hypot(stepDx, stepDy);
          if (stepLen < minFlowSpacing) {
            const push = (minFlowSpacing - stepLen) * 0.4;
            cur.x += flowX * push;
            cur.y += flowY * push;
          }
        }
      }
    }

    this.updateWidthsAndCurl(fruitRadius);
  }

  private updateWidthsAndCurl(fruitRadius: number): void {
    const spanWeight = clamp(this.peeledSpan / 0.12, 0, 1);
    const baseWidth = Math.max(13, fruitRadius * (0.125 + 0.04 * spanWeight));

    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      const u = i / (VERLET_NODE_COUNT - 1);
      // Smooth organic taper at tear crease and rounded free tip
      const widthEnvelope =
        u < 0.1
          ? 0.72 + (u / 0.1) * 0.28
          : u > 0.82
            ? 1 - ((u - 0.82) / 0.18) * 0.52
            : 1;
      this.halfWidths[i] = baseWidth * widthEnvelope;

      // Smooth front/back face flip:
      // Outer glossy orange peel near tear crease & outer curve, smoothly curling
      // to reveal the creamy inner pith underside along the hanging tail.
      if (spanWeight < 0.15) {
        this.curlPhases[i] = Math.cos(u * Math.PI * 0.72 + 0.2);
      } else {
        this.curlPhases[i] = Math.cos(
          u * Math.PI * (0.95 + this.peeledSpan * 1.15) + 0.35,
        );
      }
    }
  }

  /**
   * Converts the live 18-node Verlet chain directly into a free-falling Verlet curl
   * retaining its momentum, coiling into a wide graceful C-curl / spiral, and landing
   * in clear right / bottom-right paper desk margins (away from fruit AND bottom-left stem).
   */
  public detach(
    layout: DeskLayout,
    idealCurl: boolean,
    slotIndex: number,
    reinitAnchor?: SpiralSample,
  ): DetachedRibbon | null {
    if (!this.isActive()) return null;

    const { fruitCenterX, fruitCenterY, fruitRadius, stageWidth, stageHeight } = layout;

    // Desk margin slots clearly outside the fruit AND clear of the bottom-left stem leaf!
    // Preferentially right / bottom-right so fallen peels form a visible orange pile on the desk.
    const marginPatterns: Array<{ xNorm: number; yOffset: number; exitX: number; exitY: number }> = [
      {
        xNorm: fruitCenterX + fruitRadius * 0.92,
        yOffset: fruitRadius * 0.82,
        exitX: 1,
        exitY: 0.45,
      },
      {
        xNorm: fruitCenterX + fruitRadius * 0.65,
        yOffset: fruitRadius * 1.02,
        exitX: 0.8,
        exitY: 1,
      },
      {
        xNorm: fruitCenterX + fruitRadius * 1.02,
        yOffset: fruitRadius * 0.44,
        exitX: 1,
        exitY: 0.2,
      },
      {
        xNorm: fruitCenterX + fruitRadius * 0.32,
        yOffset: fruitRadius * 1.08,
        exitX: 0.5,
        exitY: 1,
      },
      {
        xNorm: fruitCenterX - fruitRadius * 1.04,
        yOffset: fruitRadius * 0.18,
        exitX: -1,
        exitY: 0.1,
      },
    ];

    const slot = marginPatterns[slotIndex % marginPatterns.length];
    const targetDeskX = clamp(
      slot.xNorm + (Math.random() - 0.5) * 14,
      36,
      stageWidth - 34,
    );
    const settleY = clamp(
      fruitCenterY + slot.yOffset + (Math.random() - 0.5) * 12,
      fruitCenterY + fruitRadius * 0.42,
      stageHeight - 20,
    );

    let avgX = 0;
    let avgY = 0;
    for (let i = 0; i < VERLET_NODE_COUNT; i++) {
      avgX += this.nodes[i].x;
      avgY += this.nodes[i].y;
    }
    avgX /= VERLET_NODE_COUNT;
    avgY /= VERLET_NODE_COUNT;

    const tossVx = clamp((targetDeskX - avgX) * 0.048, -6.5, 6.5);
    const tossVy = idealCurl ? -1.2 : -2.2;

    const detachedNodes: VerletNode[] = this.nodes.map((n, i) => {
      const u = i / (VERLET_NODE_COUNT - 1);
      const vx = clamp(n.x - n.oldX, -12, 12) * 0.65 + tossVx * (0.65 + u * 0.45);
      const vy = clamp(n.y - n.oldY, -12, 12) * 0.65 + tossVy * (1 - u * 0.3);
      return {
        x: n.x,
        y: n.y,
        oldX: n.x - vx,
        oldY: n.y - vy,
      };
    });

    // Preserve 95% of segLen (NOT compressed!) so the fallen peel keeps a wide graceful curl
    const detachedSegLen = Math.max(2.6, this.segLen * 0.95);

    const detached: DetachedRibbon = {
      nodes: detachedNodes,
      halfWidths: this.halfWidths.map((w) => w * 0.94),
      curlPhases: [...this.curlPhases],
      segLen: detachedSegLen,
      curlDir: this.curlDir,
      targetDeskX,
      settleY,
      settled: false,
      age: 0,
      idealCurl,
      exitDirX: slot.exitX,
      exitDirY: slot.exitY,
    };

    if (reinitAnchor) {
      this.initTabAt(reinitAnchor, fruitRadius);
    } else {
      this.reset(true);
    }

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
    );
  }
}

/**
 * Updates free-falling Verlet detached ribbons:
 * - Retains momentum & falls under gravity.
 * - Coils gently (0.08..0.14 rad/node) into a wide photographic C-curl / open spiral.
 * - Repels softly around the center fruit so fallen peels NEVER cover the mandarin.
 * - Bounces gently and settles into a persistent tactile pile on the paper desk.
 */
export function updateDetachedRibbons(
  ribbons: DetachedRibbon[],
  layout: DeskLayout,
  dtSec: number,
): void {
  const dt = clamp(dtSec, 0.004, 0.025);
  const dt2 = dt * dt;
  const damp = Math.pow(0.05, dt);
  const gravity = 820;
  const { fruitCenterX, fruitCenterY, fruitRadius, stageWidth, stageHeight } = layout;
  const exclusionRadius = fruitRadius * 1.06;

  for (let rIdx = 0; rIdx < ribbons.length; rIdx++) {
    const r = ribbons[rIdx];
    r.age += dt;
    if (r.settled) continue;

    const nodes = r.nodes;
    const count = nodes.length;

    let avgX = 0;
    for (let i = 0; i < count; i++) avgX += nodes[i].x;
    avgX /= count;
    const guideAx = clamp((r.targetDeskX - avgX) * 5.2, -380, 380);

    // 1) Verlet integration
    let totalSpeed = 0;
    for (let i = 0; i < count; i++) {
      const n = nodes[i];
      let vx = (n.x - n.oldX) * damp;
      let vy = (n.y - n.oldY) * damp;

      const vMag = Math.hypot(vx, vy);
      if (vMag > 24) {
        const s = 24 / vMag;
        vx *= s;
        vy *= s;
      }
      totalSpeed += vMag;

      n.oldX = n.x;
      n.oldY = n.y;
      n.x += vx + guideAx * dt2;
      n.y += vy + gravity * dt2;
    }

    // 2) Gentle helical curl-back memory (0.08..0.14 rad/node) -> wide graceful C-curl (r ~ 35-55px)
    const curlStiffness = 0.2;
    for (let i = 2; i < count; i++) {
      const prev2 = nodes[i - 2];
      const prev1 = nodes[i - 1];
      const cur = nodes[i];
      const prevAngle = Math.atan2(prev1.y - prev2.y, prev1.x - prev2.x);
      const u = i / (count - 1);
      const targetBend = r.curlDir * (0.08 + u * 0.06);
      const desiredAngle = prevAngle + targetBend;
      const targetX = prev1.x + Math.cos(desiredAngle) * r.segLen;
      const targetY = prev1.y + Math.sin(desiredAngle) * r.segLen;
      cur.x += (targetX - cur.x) * curlStiffness;
      cur.y += (targetY - cur.y) * curlStiffness;
    }

    // 3) Distance + anti-kink constraints + fruit exclusion + desk floor collision (5 iterations)
    const minSkipDist = r.segLen * 1.65;
    let touchingFloorCount = 0;

    for (let iter = 0; iter < 5; iter++) {
      for (let i = 0; i < count - 1; i++) {
        const a = nodes[i];
        const b = nodes[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.0001;
        const diff = ((dist - r.segLen) / dist) * 0.5;
        a.x += dx * diff;
        a.y += dy * diff;
        b.x -= dx * diff;
        b.y -= dy * diff;
      }

      // Strong anti-kink keeps detached curls wide and smooth
      for (let i = 0; i < count - 2; i++) {
        const a = nodes[i];
        const c = nodes[i + 2];
        const dx = c.x - a.x;
        const dy = c.y - a.y;
        const dist = Math.hypot(dx, dy) || 0.0001;
        if (dist < minSkipDist) {
          const push = ((minSkipDist - dist) / dist) * 0.34;
          a.x -= dx * push;
          a.y -= dy * push;
          c.x += dx * push;
          c.y += dy * push;
        }
      }

      if (iter === 4) {
        for (let i = 0; i < count; i++) {
          const n = nodes[i];

          // Never cover the center fruit: softly push nodes out of the fruit disc
          const fdx = n.x - fruitCenterX;
          const fdy = n.y - fruitCenterY;
          const fDist = Math.hypot(fdx, fdy);
          if (fDist < exclusionRadius && fDist > 0.01) {
            const pushX = (fdx / fDist) * (exclusionRadius - fDist);
            const pushY = (fdy / fDist) * (exclusionRadius - fDist);
            n.x += pushX * 0.65;
            n.y += pushY * 0.65;
          }

          // Stage horizontal margins
          if (n.x < 18) {
            n.x = 18;
            n.oldX = n.x + (n.x - n.oldX) * 0.3;
          } else if (n.x > stageWidth - 18) {
            n.x = stageWidth - 18;
            n.oldX = n.x + (n.x - n.oldX) * 0.3;
          }

          // Desk floor collision with soft bounce + paper friction
          const floorY = Math.min(stageHeight - 16, r.settleY);
          if (n.y >= floorY) {
            const vy = n.y - n.oldY;
            const vx = n.x - n.oldX;
            n.y = floorY;
            n.oldY = floorY + vy * 0.18;
            n.oldX = n.x - vx * 0.66;
            touchingFloorCount++;
          }
        }
      }
    }

    const avgVelPerFrame = totalSpeed / count;
    if ((r.age > 0.55 && touchingFloorCount >= 2 && avgVelPerFrame < 0.22) || r.age > 2.6) {
      r.settled = true;
    }
  }
}

/**
 * Renders all detached Verlet peel curls resting/tumbling on the desk.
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
  const opacity = 0.96 * (1 - easedGlide);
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
 * - 2 passes of Chaikin corner-cutting produce ~50+ ultra-smooth curve samples.
 * - Normal angle changes are clamped per step and inner edge self-crossings prevented (ZERO bowties!).
 * - Contiguous `outer` vs `inner` face runs are drawn as SINGLE continuous smooth closed paths
 *   (zero internal quad seams or zig-zag triangles!).
 * - Soft warm drop shadow (`rgba(36, 14, 0, 0.22)`, `offsetY: 7px`) + 3mm `#F5EFE4` spongy pith bevel.
 */
function renderStripMesh(
  ctx: CanvasRenderingContext2D,
  spine: readonly RibbonPoint[],
  halfWidths: readonly number[],
  curlPhases: readonly number[],
  textures: RibbonTextures,
  opacity: number,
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

  // Compute smooth normals with clamped angle change per step so adjacent normals NEVER cross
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
      const maxAngleStep = 0.14;
      normalAngle = prevNormalAngle + clamp(delta, -maxAngleStep, maxAngleStep);
    }
    prevNormalAngle = normalAngle;

    const nx = Math.cos(normalAngle);
    const ny = Math.sin(normalAngle);

    // Foreshorten width naturally as the ribbon twists edge-on
    const twistScale = 0.42 + 0.58 * Math.abs(samples[i].phase);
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

  // Pass 1: Soft warm drop shadow onto fruit/desk (`rgba(36, 14, 0, 0.22)`, `offsetY: 7px`)
  ctx.save();
  traceRibbonSubPath(ctx, leftX, leftY, rightX, rightY, 0, n, 1.5, 7);
  ctx.fillStyle = 'rgba(36, 14, 0, 0.22)';
  ctx.filter = 'blur(3.5px)';
  ctx.fill();
  ctx.restore();

  // Pass 2: 3mm physical creamy #F5EFE4 spongy cross-section bevel under the entire strip
  ctx.save();
  traceRibbonSubPath(ctx, leftX, leftY, rightX, rightY, 0, n, 1.1, 2.3);
  ctx.fillStyle = '#EAE0CE';
  ctx.fill();
  ctx.strokeStyle = '#F5EFE4';
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();

  // Pass 3: Group contiguous outer (orange) vs inner (creamy pith) runs and render
  // each run as ONE continuous smooth closed path (back-to-front: tip -> tear crease)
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

    // Base fill: real seamless WebP pattern aligned cleanly to the continuous run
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
        grad.addColorStop(0, '#FF9326');
        grad.addColorStop(0.5, '#FF6B00');
        grad.addColorStop(1, '#D85000');
      } else {
        grad.addColorStop(0, '#FCF8F0');
        grad.addColorStop(0.55, '#F5EFE4');
        grad.addColorStop(1, '#E3D7C3');
      }
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Smooth 3D cylindrical volume shading across the continuous face
    const volGrad = ctx.createLinearGradient(
      leftX[mid],
      leftY[mid],
      rightX[mid],
      rightY[mid],
    );
    if (run.isOuter) {
      volGrad.addColorStop(0, 'rgba(255, 240, 200, 0.16)');
      volGrad.addColorStop(0.5, 'rgba(255, 160, 60, 0.0)');
      volGrad.addColorStop(1, 'rgba(95, 28, 0, 0.24)');
    } else {
      volGrad.addColorStop(0, 'rgba(255, 252, 244, 0.2)');
      volGrad.addColorStop(0.55, 'rgba(245, 239, 228, 0.0)');
      volGrad.addColorStop(1, 'rgba(128, 102, 72, 0.22)');
    }
    ctx.fillStyle = volGrad;
    ctx.fill();
    ctx.restore();
  }

  // Pass 4: Single crisp continuous outer #F5EFE4 spongy pith bevel outline (ZERO internal seams!)
  ctx.save();
  ctx.strokeStyle = 'rgba(245, 239, 228, 0.94)';
  ctx.lineWidth = 2.4;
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
