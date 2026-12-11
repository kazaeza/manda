/**
 * Spiral peel curve P(t) (2.5 turns) + procedural 24-quad 2D strip-mesh peel ribbon.
 *
 * Spec:
 * - Parametric 2.5-turn spiral curve P(t), t in [0..1], starting near top-right crown
 *   and spiraling outward/downward cleanly across the fruit.
 * - 24-quad 2D strip-mesh from P(t) toward pointer/droop with natural gravity sag.
 * - Textured with peel_texture_outer.webp on front-facing quads and
 *   peel_texture_inner.webp on curled-back quads (with rich warm fallback shading).
 * - Casts soft rgba(24, 24, 27, 0.18) shadow (offsetY: 6px) onto the fruit.
 * - Supports detached ribbons falling into a curled pile at bottom-right on break
 *   or graceful full-spiral curl on unbroken completion.
 */

export const SPIRAL_TURNS = 2.5;
export const RIBBON_QUAD_COUNT = 24;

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

export interface DetachedRibbon {
  points: RibbonPoint[];
  halfWidths: number[];
  curlPhases: number[];
  vx: number;
  vy: number;
  angularVel: number;
  rotation: number;
  pivotX: number;
  pivotY: number;
  settled: boolean;
  settleY: number;
  age: number;
  idealCurl: boolean;
}

/**
 * Smooth 2.5-turn parametric spiral P(t), t in [0..1].
 * Starts near the top-right crown and winds clockwise outward/downward
 * across the entire fruit silhouette.
 */
export function evaluateSpiral(
  rawT: number,
  cx: number,
  cy: number,
  fruitRadius: number,
): SpiralSample {
  const t = Math.max(0, Math.min(1, rawT));
  const startAngle = -Math.PI * 0.32; // Top-right crown
  const totalAngle = SPIRAL_TURNS * Math.PI * 2;
  const theta = startAngle + t * totalAngle;

  // Center gently descends from upper crown toward fruit center so the spiral
  // starts high on the top-right shoulder and finishes around the lower rim.
  const offsetY = -fruitRadius * 0.26 * (1 - t);
  const r = fruitRadius * (0.19 + 0.81 * t);
  const rx = r;
  const ry = r * 0.91;

  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const x = cx + cosT * rx;
  const y = cy + offsetY + sinT * ry;

  // Analytic derivative dP/dt
  const drdt = fruitRadius * 0.81;
  const dOffsetYdt = fruitRadius * 0.26;
  const dxdt = drdt * cosT - rx * sinT * totalAngle;
  const dydt = dOffsetYdt + drdt * 0.91 * sinT + ry * cosT * totalAngle;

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
  samples = 96,
): string {
  const startT = Math.max(0, Math.min(1, fromT));
  if (startT >= 0.995) return '';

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
 * Active peel ribbon state: dynamically tracks P(t) to pointer/droop
 * using a 24-quad 2D strip-mesh.
 */
export class ActivePeelRibbon {
  public readonly spine: RibbonPoint[] = Array.from(
    { length: RIBBON_QUAD_COUNT + 1 },
    () => ({ x: 0, y: 0 }),
  );
  public readonly halfWidths: number[] = new Array(RIBBON_QUAD_COUNT + 1).fill(12);
  public readonly curlPhases: number[] = new Array(RIBBON_QUAD_COUNT + 1).fill(0);

  private active = false;
  private tipX = 0;
  private tipY = 0;
  private tipVx = 0;
  private tipVy = 0;
  private peeledSpan = 0;
  private phaseTime = 0;

  public reset(): void {
    this.active = false;
    this.peeledSpan = 0;
    this.tipVx = 0;
    this.tipVy = 0;
  }

  public isActive(): boolean {
    return this.active && this.peeledSpan > 0.008;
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
    const dt = Math.min(0.033, Math.max(0.001, dtSec));
    this.phaseTime += dt;
    this.peeledSpan = Math.max(0, peeledSpan);

    if (this.peeledSpan <= 0.004) {
      this.active = false;
      this.tipX = anchor.x;
      this.tipY = anchor.y;
      return;
    }

    const baseWidth = Math.max(13, fruitRadius * 0.165);
    // Ribbon length grows smoothly with peeled span, capped for visual grace
    const desiredLen = Math.min(
      fruitRadius * 2.1,
      Math.max(22, this.peeledSpan * fruitRadius * 5.2),
    );

    if (!this.active) {
      this.active = true;
      this.tipX = anchor.x - anchor.tx * 16;
      this.tipY = anchor.y - anchor.ty * 16 + 18;
      this.tipVx = 0;
      this.tipVy = 0;
    }

    // Target position for the free tip of the peel ribbon:
    // While dragging, pulled behind/below the tear point toward pointer with natural gravity sag.
    let targetX: number;
    let targetY: number;

    if (isDragging) {
      const pullDx = pointerX - anchor.x;
      const pullDy = pointerY - anchor.y;
      const pullDist = Math.hypot(pullDx, pullDy);
      const maxPull = desiredLen * 0.85;
      const clampedScale = pullDist > maxPull && pullDist > 1 ? maxPull / pullDist : 1;

      targetX =
        anchor.x +
        pullDx * clampedScale * 0.55 -
        anchor.tx * Math.min(desiredLen * 0.45, 70);
      targetY =
        anchor.y +
        pullDy * clampedScale * 0.55 +
        desiredLen * 0.48 +
        Math.sin(this.phaseTime * 3.1) * 3;
    } else {
      targetX = anchor.x - anchor.tx * desiredLen * 0.32 + 12;
      targetY = anchor.y + desiredLen * 0.72;
    }

    // Spring-damper for the ribbon tip so it feels supple and weighty
    const stiffness = isDragging ? 95 : 55;
    const damping = isDragging ? 13 : 9;
    const ax = (targetX - this.tipX) * stiffness - this.tipVx * damping;
    const ay = (targetY - this.tipY) * stiffness - this.tipVy * damping + 140;
    this.tipVx += ax * dt;
    this.tipVy += ay * dt;
    this.tipX += this.tipVx * dt;
    this.tipY += this.tipVy * dt;

    // Cubic Bezier control points for an organic citrus peel curl:
    // P0 = tear anchor on fruit
    // P1 = peels outward along -tangent + gentle outward lift
    // P2 = curls under gravity with slight helical sway
    // P3 = spring-damped free tip
    const p0x = anchor.x;
    const p0y = anchor.y;

    const lift = Math.min(desiredLen * 0.42, fruitRadius * 0.62);
    const p1x = p0x - anchor.tx * lift + anchor.nx * lift * 0.25;
    const p1y = p0y - anchor.ty * lift + lift * 0.35;

    const curlSway = Math.sin(this.peeledSpan * 10 + this.phaseTime * 1.4) * (desiredLen * 0.24);
    const p2x = (p1x + this.tipX) * 0.5 + curlSway;
    const p2y = Math.max(p1y, this.tipY) + desiredLen * 0.16;

    const p3x = this.tipX;
    const p3y = this.tipY;

    const n = RIBBON_QUAD_COUNT;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const inv = 1 - u;
      const b0 = inv * inv * inv;
      const b1 = 3 * inv * inv * u;
      const b2 = 3 * inv * u * u;
      const b3 = u * u * u;

      // Subtle helical curl offset along the lower half of the ribbon
      const helixAmp = Math.min(26, desiredLen * 0.16) * u * u;
      const helixAngle = u * Math.PI * (1.4 + this.peeledSpan * 2.4);

      this.spine[i].x = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x + Math.cos(helixAngle) * helixAmp;
      this.spine[i].y = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y + Math.sin(helixAngle) * helixAmp * 0.35;

      // Taper slightly at the tear point and free tip
      const widthEnvelope =
        u < 0.08
          ? 0.72 + (u / 0.08) * 0.28
          : u > 0.86
            ? 1 - ((u - 0.86) / 0.14) * 0.42
            : 1;
      this.halfWidths[i] = baseWidth * widthEnvelope;

      // Curl twist phase determines front-facing (outer peel) vs curled-back (inner pith).
      // Near the tear point (u=0..0.38) it shows outer orange peel; in the hanging curl
      // it twists naturally to reveal the creamy inner pith underside (like Ref Screen 1!).
      this.curlPhases[i] = Math.cos(u * Math.PI * (1.25 + this.peeledSpan * 1.45) - 0.35);
    }
  }

  /**
   * Detaches the current ribbon into a falling physical curl (on premature pointerup
   * or unbroken completion).
   */
  public detach(
    deskBottomY: number,
    targetDeskX: number,
    idealCurl: boolean,
  ): DetachedRibbon | null {
    if (!this.isActive()) {
      return null;
    }

    let sumX = 0;
    let sumY = 0;
    const pts: RibbonPoint[] = this.spine.map((p) => {
      sumX += p.x;
      sumY += p.y;
      return { x: p.x, y: p.y };
    });
    const pivotX = sumX / pts.length;
    const pivotY = sumY / pts.length;

    const dxToDesk = targetDeskX - pivotX;

    const detached: DetachedRibbon = {
      points: pts,
      halfWidths: [...this.halfWidths],
      curlPhases: [...this.curlPhases],
      vx: dxToDesk * (idealCurl ? 0.9 : 1.35) + (Math.random() - 0.5) * 40,
      vy: idealCurl ? 30 : -45,
      angularVel: (idealCurl ? 0.85 : 1.9) * (Math.random() > 0.5 ? 1 : -1),
      rotation: 0,
      pivotX,
      pivotY,
      settled: false,
      settleY: deskBottomY - (Math.random() * 14),
      age: 0,
      idealCurl,
    };

    this.reset();
    return detached;
  }

  public render(ctx: CanvasRenderingContext2D, textures: RibbonTextures): void {
    if (!this.isActive()) return;
    renderStripMesh(
      ctx,
      this.spine,
      this.halfWidths,
      this.curlPhases,
      textures,
      1,
    );
  }
}

/**
 * Updates falling detached ribbons so they settle into a neat pile on the bottom-right desk.
 */
export function updateDetachedRibbons(
  ribbons: DetachedRibbon[],
  dtSec: number,
): void {
  const dt = Math.min(0.033, Math.max(0.001, dtSec));

  for (let i = 0; i < ribbons.length; i++) {
    const r = ribbons[i];
    r.age += dt;
    if (r.settled) continue;

    r.vy += 680 * dt;
    r.vx *= Math.pow(0.32, dt);

    const dx = r.vx * dt;
    const dy = r.vy * dt;
    r.pivotX += dx;
    r.pivotY += dy;
    r.rotation += r.angularVel * dt;
    r.angularVel *= Math.pow(0.45, dt);

    let maxY = -Infinity;
    for (let j = 0; j < r.points.length; j++) {
      r.points[j].x += dx;
      r.points[j].y += dy;
      if (r.points[j].y > maxY) {
        maxY = r.points[j].y;
      }
    }

    if (maxY >= r.settleY) {
      const overshoot = maxY - r.settleY;
      for (let j = 0; j < r.points.length; j++) {
        r.points[j].y -= overshoot;
      }
      r.pivotY -= overshoot;
      if (Math.abs(r.vy) < 90) {
        r.settled = true;
        r.vx = 0;
        r.vy = 0;
        r.angularVel = 0;
      } else {
        // Soft damped bounce on the paper desk
        r.vy = -r.vy * 0.22;
        r.vx *= 0.55;
        r.angularVel *= 0.4;
      }
    }
  }
}

export function renderDetachedRibbons(
  ctx: CanvasRenderingContext2D,
  ribbons: DetachedRibbon[],
  textures: RibbonTextures,
): void {
  for (let i = 0; i < ribbons.length; i++) {
    const r = ribbons[i];
    ctx.save();
    ctx.translate(r.pivotX, r.pivotY);
    ctx.rotate(r.rotation * 0.45);
    const scale = r.settled ? 0.72 : Math.max(0.72, 1 - r.age * 0.28);
    ctx.scale(scale, scale);
    ctx.translate(-r.pivotX, -r.pivotY);

    renderStripMesh(
      ctx,
      r.points,
      r.halfWidths,
      r.curlPhases,
      textures,
      0.95,
    );

    ctx.restore();
  }
}

/**
 * Core 24-quad strip-mesh renderer.
 * - Pass 1: Soft shadow onto fruit (`rgba(24, 24, 27, 0.18)`, `offsetY: 6px`).
 * - Pass 2: 24 textured quads switching between outer orange peel & inner creamy pith
 *   depending on normal curl orientation, with 3D fold shading and pith edge thickness.
 */
function renderStripMesh(
  ctx: CanvasRenderingContext2D,
  spine: RibbonPoint[],
  halfWidths: number[],
  curlPhases: number[],
  textures: RibbonTextures,
  opacity: number,
): void {
  const n = spine.length - 1;
  if (n < 1) return;

  // Precompute left/right ribbon edge vertices
  const leftX = new Float32Array(n + 1);
  const leftY = new Float32Array(n + 1);
  const rightX = new Float32Array(n + 1);
  const rightY = new Float32Array(n + 1);

  for (let i = 0; i <= n; i++) {
    const prev = spine[Math.max(0, i - 1)];
    const next = spine[Math.min(n, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    // Foreshorten width slightly as the ribbon twists edge-on
    const twistScale = 0.34 + 0.66 * Math.abs(curlPhases[i]);
    const hw = halfWidths[i] * twistScale;

    leftX[i] = spine[i].x + nx * hw;
    leftY[i] = spine[i].y + ny * hw;
    rightX[i] = spine[i].x - nx * hw;
    rightY[i] = spine[i].y - ny * hw;
  }

  ctx.save();
  ctx.globalAlpha = opacity;

  // Pass 1: Soft shadow under ribbon (`rgba(24, 24, 27, 0.18)`, `offsetY: 6px`)
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(leftX[0], leftY[0] + 6);
  for (let i = 1; i <= n; i++) {
    ctx.lineTo(leftX[i], leftY[i] + 6);
  }
  for (let i = n; i >= 0; i--) {
    ctx.lineTo(rightX[i], rightY[i] + 6);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(24, 24, 27, 0.18)';
  ctx.filter = 'blur(3px)';
  ctx.fill();
  ctx.restore();

  // Pass 2: 24 individual textured quads (draw back-to-front from tip to tear point
  // so the freshly lifting peel near P(t) naturally overlaps the hanging curl!)
  for (let i = n - 1; i >= 0; i--) {
    const phaseMid = (curlPhases[i] + curlPhases[i + 1]) * 0.5;
    const isOuter = phaseMid >= 0;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(leftX[i], leftY[i]);
    ctx.lineTo(rightX[i], rightY[i]);
    ctx.lineTo(rightX[i + 1], rightY[i + 1]);
    ctx.lineTo(leftX[i + 1], leftY[i + 1]);
    ctx.closePath();

    // Base fill: real seamless WebP pattern if loaded, else rich warm citrus fallback
    const pattern = isOuter ? textures.outerPattern : textures.innerPattern;
    if (pattern) {
      if (typeof DOMMatrix !== 'undefined' && pattern.setTransform) {
        const segDx = spine[i + 1].x - spine[i].x;
        const segDy = spine[i + 1].y - spine[i].y;
        const angleRad = Math.atan2(segDy, segDx);
        const m = new DOMMatrix()
          .translate(spine[i].x, spine[i].y)
          .rotate((angleRad * 180) / Math.PI)
          .scale(0.32, 0.32);
        pattern.setTransform(m);
      }
      ctx.fillStyle = pattern;
      ctx.fill();
    } else {
      const grad = ctx.createLinearGradient(
        leftX[i],
        leftY[i],
        rightX[i],
        rightY[i],
      );
      if (isOuter) {
        grad.addColorStop(0, '#FF8A1F');
        grad.addColorStop(0.5, '#FF6B00');
        grad.addColorStop(1, '#D95300');
      } else {
        grad.addColorStop(0, '#FAF5EC');
        grad.addColorStop(0.55, '#F5EFE4');
        grad.addColorStop(1, '#E5DAC6');
      }
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Subtle 3D fold shading based on curl angle so bends have real depth
    const lightIntensity = Math.abs(phaseMid);
    const shadeAlpha = Math.max(0, (1 - lightIntensity) * 0.34);
    if (shadeAlpha > 0.01) {
      ctx.fillStyle = isOuter
        ? `rgba(110, 36, 0, ${shadeAlpha.toFixed(3)})`
        : `rgba(120, 96, 68, ${(shadeAlpha * 0.75).toFixed(3)})`;
      ctx.fill();
    }

    // Crisp creamy pith thickness along the outer edges of the ribbon
    ctx.strokeStyle = isOuter
      ? 'rgba(245, 239, 228, 0.85)'
      : 'rgba(232, 118, 22, 0.55)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(leftX[i], leftY[i]);
    ctx.lineTo(leftX[i + 1], leftY[i + 1]);
    ctx.moveTo(rightX[i], rightY[i]);
    ctx.lineTo(rightX[i + 1], rightY[i + 1]);
    ctx.stroke();

    ctx.restore();
  }

  ctx.restore();
}
