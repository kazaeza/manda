/**
 * Fixed 60-particle citrus essential oil spray pool (Layer 4).
 *
 * Spec:
 * - Hard cap: 60 active particles for rock-solid 60fps on mobile WebViews.
 * - Emit 8-12 micro-droplets every 70ms when drag speed > 220 px/s.
 * - 30% stick to the glass screen as tiny refractive translucent lenses
 *   with a crisp white micro-highlight, fading out over 2.8s.
 */

export const MAX_OIL_PARTICLES = 60;
export const OIL_SPEED_THRESHOLD_PX_S = 220;
export const OIL_EMIT_INTERVAL_MS = 70;
export const GLASS_DROPLET_FADE_SEC = 2.8;

interface OilParticle {
  active: boolean;
  kind: 'air' | 'glass';
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  age: number;
  maxAge: number;
  /** Time spent flying before sticking to glass (for 'glass' kind). */
  stickDelay: number;
  stuck: boolean;
  hueShift: number;
}

function createEmptyParticle(): OilParticle {
  return {
    active: false,
    kind: 'air',
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    radius: 2,
    age: 0,
    maxAge: 0.6,
    stickDelay: 0,
    stuck: false,
    hueShift: 0,
  };
}

export class OilParticlePool {
  private readonly pool: OilParticle[];
  private cursor = 0;
  private lastEmitMs = -1000;

  constructor(capacity = MAX_OIL_PARTICLES) {
    this.pool = Array.from({ length: capacity }, createEmptyParticle);
  }

  public reset(): void {
    for (let i = 0; i < this.pool.length; i++) {
      this.pool[i].active = false;
    }
    this.cursor = 0;
    this.lastEmitMs = -1000;
  }

  private acquire(): OilParticle {
    // Prefer an inactive slot first
    for (let i = 0; i < this.pool.length; i++) {
      const idx = (this.cursor + i) % this.pool.length;
      if (!this.pool[idx].active) {
        this.cursor = (idx + 1) % this.pool.length;
        return this.pool[idx];
      }
    }
    // Pool full: recycle oldest/next slot (strict 60 cap)
    const p = this.pool[this.cursor];
    this.cursor = (this.cursor + 1) % this.pool.length;
    return p;
  }

  /**
   * Emits 8-12 citrus oil micro-droplets if speed > 220 px/s and >= 70ms elapsed.
   * Returns true if a burst was emitted (caller triggers soundEngine.playOilSpray).
   */
  public tryEmitSpray(
    x: number,
    y: number,
    dirX: number,
    dirY: number,
    speedPxPerSec: number,
    nowMs: number,
  ): boolean {
    if (speedPxPerSec <= OIL_SPEED_THRESHOLD_PX_S) {
      return false;
    }
    if (nowMs - this.lastEmitMs < OIL_EMIT_INTERVAL_MS) {
      return false;
    }
    this.lastEmitMs = nowMs;

    const count = 8 + Math.floor(Math.random() * 5); // 8..12 droplets
    const baseAngle = Math.atan2(dirY, dirX);
    const speedFactor = Math.min(1.6, Math.max(0.75, speedPxPerSec / 480));

    for (let i = 0; i < count; i++) {
      const p = this.acquire();
      const isGlass = Math.random() < 0.3; // 30% stick to glass
      // Spray fan centered slightly outward from tear direction
      const spread = (Math.random() - 0.5) * 1.45;
      const angle = baseAngle + spread;
      const launchSpeed = (95 + Math.random() * 195) * speedFactor;

      p.active = true;
      p.kind = isGlass ? 'glass' : 'air';
      p.x = x + (Math.random() - 0.5) * 8;
      p.y = y + (Math.random() - 0.5) * 8;
      p.vx = Math.cos(angle) * launchSpeed;
      p.vy = Math.sin(angle) * launchSpeed - (25 + Math.random() * 45);
      p.age = 0;
      p.stuck = false;
      p.hueShift = Math.random();

      if (isGlass) {
        p.radius = 2.6 + Math.random() * 3.8;
        p.stickDelay = 0.05 + Math.random() * 0.14;
        p.maxAge = p.stickDelay + GLASS_DROPLET_FADE_SEC;
      } else {
        p.radius = 1.2 + Math.random() * 2.1;
        p.stickDelay = 0;
        p.maxAge = 0.38 + Math.random() * 0.36;
      }
    }

    return true;
  }

  public update(dtSec: number): void {
    const dt = Math.min(0.05, Math.max(0, dtSec));
    if (dt <= 0) return;

    const airDrag = Math.pow(0.14, dt);

    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.active) continue;

      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        continue;
      }

      if (p.kind === 'glass') {
        if (!p.stuck) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          p.vx *= airDrag;
          p.vy *= airDrag;
          if (p.age >= p.stickDelay) {
            p.stuck = true;
            p.vx = 0;
            p.vy = 0;
          }
        } else {
          // Very faint downward gravity creep on glass for realism
          p.y += 1.4 * dt;
        }
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= airDrag;
        p.vy = p.vy * airDrag + 420 * dt;
      }
    }
  }

  public render(ctx: CanvasRenderingContext2D): void {
    ctx.save();

    // Pass 1: airborne citrus mist droplets
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.active || p.kind !== 'air') continue;

      const lifeT = p.age / p.maxAge;
      const alpha = Math.max(0, (1 - lifeT) * (1 - lifeT) * 0.85);
      if (alpha <= 0.01) continue;

      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fillStyle =
        p.hueShift > 0.45
          ? `rgba(255, 168, 52, ${alpha.toFixed(3)})`
          : `rgba(255, 214, 128, ${alpha.toFixed(3)})`;
      ctx.fill();

      // Tiny bright glint
      ctx.beginPath();
      ctx.arc(
        p.x - p.radius * 0.28,
        p.y - p.radius * 0.28,
        p.radius * 0.36,
        0,
        Math.PI * 2,
      );
      ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(3)})`;
      ctx.fill();
    }

    // Pass 2: glass-stuck refractive lens droplets (fade out over 2.8s)
    for (let i = 0; i < this.pool.length; i++) {
      const p = this.pool[i];
      if (!p.active || p.kind !== 'glass') continue;

      const stuckAge = Math.max(0, p.age - p.stickDelay);
      const fadeProgress = Math.min(1, stuckAge / GLASS_DROPLET_FADE_SEC);
      // Hold visible briefly then evaporate smoothly
      const alpha =
        fadeProgress < 0.15
          ? 0.92
          : Math.max(0, 0.92 * (1 - (fadeProgress - 0.15) / 0.85));
      if (alpha <= 0.01) continue;

      const r = p.radius * (1 - fadeProgress * 0.18);

      // Subtle lens shadow below droplet
      ctx.beginPath();
      ctx.arc(p.x + 0.5, p.y + 1.1, r * 1.04, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(24, 24, 27, ${(alpha * 0.09).toFixed(3)})`;
      ctx.fill();

      // Translucent refractive citrus oil body
      const grad = ctx.createRadialGradient(
        p.x - r * 0.28,
        p.y - r * 0.28,
        r * 0.1,
        p.x,
        p.y,
        r,
      );
      grad.addColorStop(0, `rgba(255, 252, 240, ${(alpha * 0.55).toFixed(3)})`);
      grad.addColorStop(0.65, `rgba(255, 204, 118, ${(alpha * 0.22).toFixed(3)})`);
      grad.addColorStop(1, `rgba(255, 148, 38, ${(alpha * 0.34).toFixed(3)})`);

      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      // Fine refractive rim
      ctx.strokeStyle = `rgba(255, 255, 255, ${(alpha * 0.45).toFixed(3)})`;
      ctx.lineWidth = 0.75;
      ctx.stroke();

      // Crisp white specular micro-highlight
      ctx.beginPath();
      ctx.arc(p.x - r * 0.32, p.y - r * 0.32, Math.max(0.75, r * 0.28), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${(alpha * 0.95).toFixed(3)})`;
      ctx.fill();
    }

    ctx.restore();
  }

  public hasActive(): boolean {
    for (let i = 0; i < this.pool.length; i++) {
      if (this.pool[i].active) return true;
    }
    return false;
  }
}
