import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS, loadImage } from '../engine/sceneLayout';
import type { PrankOverlayProps } from '../types/game';

interface OilBurstDrop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  stuck: boolean;
  life: number;
  maxLife: number;
}

interface Vec2 {
  x: number;
  y: number;
}

const HOLD_DURATION_MS = 450;
const PEEL_SEGMENTS = 24;
const PEEL_CANVAS_SIZE = 260;

export const PrankOverlay: React.FC<PrankOverlayProps> = ({
  open,
  sessionId,
  onClose,
  onPrankSent,
}) => {
  const [holdProgress, setHoldProgress] = useState(0);
  const [spraying, setSpraying] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const sprayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const peelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const peelZoneRef = useRef<HTMLDivElement | null>(null);

  const dropsRef = useRef<OilBurstDrop[]>([]);
  const sprayFlashRef = useRef<{ x: number; y: number; life: number; maxLife: number } | null>(null);
  const sprayRafRef = useRef<number | null>(null);

  const peelRafRef = useRef<number | null>(null);
  const holdRafRef = useRef<number | null>(null);
  const holdStartRef = useRef<number | null>(null);
  const triggeredRef = useRef(false);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartDistRef = useRef<number | null>(null);

  // Live bend animation state (0 = natural convex arch, 1 = tightly folded toward orange rind)
  const targetBendRef = useRef(0);
  const currentBendRef = useRef(0);
  const bendVelRef = useRef(0);
  const hapticStepRef = useRef(0);

  // Loaded peel textures (with warm gradient fallback while loading)
  const outerImgRef = useRef<HTMLImageElement | null>(null);
  const innerImgRef = useRef<HTMLImageElement | null>(null);
  const outerPatternRef = useRef<CanvasPattern | null>(null);
  const innerPatternRef = useRef<CanvasPattern | null>(null);

  // Sync MAX BackButton while overlay is open
  useEffect(() => {
    if (!open) return;
    maxBridge.showBackButton();
    const unsub = maxBridge.onBackButtonClick(onClose);
    return () => {
      unsub();
      maxBridge.hideBackButton();
    };
  }, [open, onClose]);

  // Preload peel outer & inner textures when opened
  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    void loadImage(ASSET_URLS.peelOuter)
      .then((img) => {
        if (!cancelled) {
          outerImgRef.current = img;
          outerPatternRef.current = null;
        }
      })
      .catch(() => undefined);

    void loadImage(ASSET_URLS.peelInner)
      .then((img) => {
        if (!cancelled) {
          innerImgRef.current = img;
          innerPatternRef.current = null;
        }
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [open]);

  // Reset state whenever closed
  useEffect(() => {
    if (!open) {
      setHoldProgress(0);
      setSpraying(false);
      setStatusNote(null);
      triggeredRef.current = false;
      targetBendRef.current = 0;
      currentBendRef.current = 0;
      bendVelRef.current = 0;
      hapticStepRef.current = 0;
      activePointersRef.current.clear();
      pinchStartDistRef.current = null;
      dropsRef.current = [];
      sprayFlashRef.current = null;
      if (holdRafRef.current !== null) {
        window.cancelAnimationFrame(holdRafRef.current);
        holdRafRef.current = null;
      }
      if (sprayRafRef.current !== null) {
        window.cancelAnimationFrame(sprayRafRef.current);
        sprayRafRef.current = null;
      }
      if (peelRafRef.current !== null) {
        window.cancelAnimationFrame(peelRafRef.current);
        peelRafRef.current = null;
      }
    }
  }, [open]);

  const updateProgressiveHaptics = useCallback((bend: number) => {
    if (bend >= 0.85 && hapticStepRef.current < 3) {
      hapticStepRef.current = 3;
      maxBridge.hapticSelection();
    } else if (bend >= 0.6 && hapticStepRef.current < 2) {
      hapticStepRef.current = 2;
      maxBridge.hapticSelection();
    } else if (bend >= 0.3 && hapticStepRef.current < 1) {
      hapticStepRef.current = 1;
      maxBridge.hapticSelection();
    }
  }, []);

  // 60fps 2D Canvas dynamically bending 24-segment tangerine peel strip
  useEffect(() => {
    if (!open) return;
    const canvas = peelCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(PEEL_CANVAS_SIZE * dpr);
    canvas.height = Math.round(PEEL_CANVAS_SIZE * dpr);

    let lastTs = performance.now();

    const drawPeel = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      // Spring-damper physics for tactile bend & snap recoil
      const stiffness = triggeredRef.current ? 340 : 210;
      const damping = triggeredRef.current ? 19 : 22;
      const accel =
        (targetBendRef.current - currentBendRef.current) * stiffness -
        bendVelRef.current * damping;
      bendVelRef.current += accel * dt;
      currentBendRef.current += bendVelRef.current * dt;

      const bend = Math.max(-0.08, Math.min(1.18, currentBendRef.current));
      const clampedBend = Math.max(0, Math.min(1, bend));

      // Subtle tension micro-tremor when bend > 0.7
      let tremorX = 0;
      let tremorY = 0;
      if (clampedBend > 0.7 && !triggeredRef.current) {
        const amp = ((clampedBend - 0.7) / 0.3) * 2.1;
        tremorX = Math.sin(now * 0.068) * amp;
        tremorY = Math.cos(now * 0.083) * amp * 0.75;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, PEEL_CANVAS_SIZE, PEEL_CANVAS_SIZE);

      const cx = PEEL_CANVAS_SIZE * 0.5 + tremorX;
      // Shift center crease slightly downward as tips rise upward so the folded peel stays centered
      const creaseY = PEEL_CANVAS_SIZE * 0.5 + 8 + bend * 36 + tremorY;

      // Build 25 centerline points (24 segments) by integrating arc length from center outward
      // so strip length stays physically invariant as it bends UPWARD/INWARD toward the orange rind!
      const halfSegs = PEEL_SEGMENTS / 2;
      const halfLen = 84;
      const ds = halfLen / halfSegs;

      const rightPts: Vec2[] = [{ x: cx, y: creaseY }];
      let rx = cx;
      let ry = creaseY;

      for (let k = 1; k <= halfSegs; k++) {
        const u = k / halfSegs;
        // At rest (bend = 0): natural fruit arch curving gently downward (+angle)
        // As bend -> 1: sharp bend UPWARD & INWARD toward orange rind side (-angle past -PI/2!)
        const thetaRest = 0.4 * u;
        const thetaBent = -1.82 * Math.pow(u, 0.74);
        const theta = thetaRest + (thetaBent - thetaRest) * bend;
        rx += Math.cos(theta) * ds;
        ry += Math.sin(theta) * ds;
        rightPts.push({ x: rx, y: ry });
      }

      // Assemble full strip from left tip (i=0) to center (i=12) to right tip (i=24)
      const centerPts: Vec2[] = [];
      for (let k = halfSegs; k >= 1; k--) {
        const p = rightPts[k];
        centerPts.push({ x: cx - (p.x - cx), y: p.y });
      }
      for (let k = 0; k <= halfSegs; k++) {
        centerPts.push(rightPts[k]);
      }

      // Compute outward-orange normal (points UP / toward orange rind side)
      const normals: Vec2[] = [];
      for (let i = 0; i < centerPts.length; i++) {
        const prev = centerPts[Math.max(0, i - 1)];
        const next = centerPts[Math.min(centerPts.length - 1, i + 1)];
        const tx = next.x - prev.x;
        const ty = next.y - prev.y;
        const len = Math.hypot(tx, ty) || 1;
        // Tangent goes left->right; rotating -90° gives upward normal (ty/len, -tx/len)
        normals.push({ x: ty / len, y: -tx / len });
      }

      // Build ribbon polygons:
      // - Orange outer rind ribbon (top / facing viewer & upward into the fold)
      // - Creamy #F5EFE4 spongy pith band (~6.5px thick along the underside)
      const outerTop: Vec2[] = [];
      const midLine: Vec2[] = [];
      const pithBottom: Vec2[] = [];

      for (let i = 0; i < centerPts.length; i++) {
        const t = i / PEEL_SEGMENTS;
        const s = t * 2 - 1; // -1..1
        // Organic fleshy taper toward the two ends of the peel strip
        const taper = 0.48 + 0.52 * Math.pow(Math.max(0, 1 - s * s), 0.42);
        // Orange rind face thickness in 3/4 view + spongy pith edge (~6.5px)
        const orangeH = 22 * taper;
        const pithH = 7.2 * (0.65 + 0.35 * taper);

        const p = centerPts[i];
        const n = normals[i];

        outerTop.push({ x: p.x + n.x * orangeH, y: p.y + n.y * orangeH });
        midLine.push({ x: p.x, y: p.y });
        pithBottom.push({ x: p.x - n.x * pithH, y: p.y - n.y * pithH });
      }

      // 1. Soft studio contact shadow underneath the peel
      ctx.save();
      const shadowW = 78 - clampedBend * 32;
      const shadowY = creaseY + 26 - clampedBend * 4;
      const shadowGrad = ctx.createRadialGradient(cx, shadowY, 6, cx, shadowY, shadowW);
      shadowGrad.addColorStop(0, 'rgba(24, 24, 27, 0.20)');
      shadowGrad.addColorStop(0.6, 'rgba(24, 24, 27, 0.07)');
      shadowGrad.addColorStop(1, 'rgba(24, 24, 27, 0)');
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.ellipse(cx, shadowY, shadowW, 18, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // Helper to trace closed ribbon between two edge point arrays
      const traceRibbon = (edgeA: Vec2[], edgeB: Vec2[]) => {
        ctx.beginPath();
        ctx.moveTo(edgeA[0].x, edgeA[0].y);
        for (let i = 1; i < edgeA.length; i++) {
          ctx.lineTo(edgeA[i].x, edgeA[i].y);
        }
        for (let i = edgeB.length - 1; i >= 0; i--) {
          ctx.lineTo(edgeB[i].x, edgeB[i].y);
        }
        ctx.closePath();
      };

      // 2. Creamy spongy white pith underside (#F5EFE4)
      ctx.save();
      traceRibbon(midLine, pithBottom);

      if (innerImgRef.current && !innerPatternRef.current) {
        innerPatternRef.current = ctx.createPattern(innerImgRef.current, 'repeat');
      }
      if (innerPatternRef.current) {
        ctx.fillStyle = '#F5EFE4';
        ctx.fill();
        ctx.save();
        ctx.clip();
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = innerPatternRef.current;
        ctx.fillRect(0, 0, PEEL_CANVAS_SIZE, PEEL_CANVAS_SIZE);
        ctx.restore();
      } else {
        const pithGrad = ctx.createLinearGradient(0, creaseY - 40, 0, creaseY + 24);
        pithGrad.addColorStop(0, '#FBF7F0');
        pithGrad.addColorStop(0.55, '#F5EFE4');
        pithGrad.addColorStop(1, '#E4DAC8');
        ctx.fillStyle = pithGrad;
        ctx.fill();
      }
      ctx.strokeStyle = 'rgba(182, 166, 142, 0.55)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      // 3. Dimpled orange outer rind (top face, folding inward onto itself as bend -> 1)
      ctx.save();
      traceRibbon(outerTop, midLine);

      const rindGrad = ctx.createLinearGradient(cx - 75, creaseY - 70, cx + 75, creaseY + 20);
      rindGrad.addColorStop(0, '#FF9B35');
      rindGrad.addColorStop(0.32, '#FF7414');
      rindGrad.addColorStop(0.5, '#F25C00');
      rindGrad.addColorStop(0.72, '#FF7D1F');
      rindGrad.addColorStop(1, '#E65800');
      ctx.fillStyle = rindGrad;
      ctx.fill();

      ctx.clip();

      // Overlay photorealistic outer rind texture if loaded
      if (outerImgRef.current && !outerPatternRef.current) {
        outerPatternRef.current = ctx.createPattern(outerImgRef.current, 'repeat');
      }
      if (outerPatternRef.current) {
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.translate(cx - 110, creaseY - 110);
        ctx.scale(0.38, 0.38);
        ctx.fillStyle = outerPatternRef.current;
        ctx.fillRect(0, 0, 760, 760);
        ctx.restore();
      }

      // Subtle tactile citrus oil-gland dimples along the strip
      ctx.fillStyle = 'rgba(168, 52, 0, 0.22)';
      for (let i = 2; i < centerPts.length - 2; i += 2) {
        const p = centerPts[i];
        const n = normals[i];
        const offset = i % 4 === 0 ? 11 : 6;
        ctx.beginPath();
        ctx.arc(p.x + n.x * offset, p.y + n.y * offset, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }

      // Top ridge specular highlight (oil sheen)
      ctx.beginPath();
      for (let i = 1; i < outerTop.length - 1; i++) {
        const p = outerTop[i];
        const n = normals[i];
        const sx = p.x - n.x * 3.5;
        const sy = p.y - n.y * 3.5;
        if (i === 1) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = `rgba(255, 240, 205, ${0.34 + clampedBend * 0.28})`;
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Compression shadow & pressurized oil glint inside the fold crease as bend increases
      if (clampedBend > 0.15) {
        const creaseAlpha = (clampedBend - 0.15) / 0.85;
        const creaseGrad = ctx.createRadialGradient(
          cx,
          creaseY - 10,
          2,
          cx,
          creaseY - 10,
          28,
        );
        creaseGrad.addColorStop(0, `rgba(140, 38, 0, ${(creaseAlpha * 0.42).toFixed(3)})`);
        creaseGrad.addColorStop(1, 'rgba(140, 38, 0, 0)');
        ctx.fillStyle = creaseGrad;
        ctx.fillRect(cx - 32, creaseY - 40, 64, 54);
      }

      ctx.restore();

      // Crisp warm border around outer rind
      ctx.save();
      traceRibbon(outerTop, midLine);
      ctx.strokeStyle = 'rgba(196, 68, 0, 0.45)';
      ctx.lineWidth = 1.1;
      ctx.stroke();
      ctx.restore();

      // Highlight the compressed oil-gland burst point at the orange crease when nearly ready
      if (clampedBend > 0.45) {
        const glow = (clampedBend - 0.45) / 0.55;
        ctx.save();
        const glintGrad = ctx.createRadialGradient(
          cx,
          creaseY - 16,
          1,
          cx,
          creaseY - 16,
          18 + glow * 14,
        );
        glintGrad.addColorStop(0, `rgba(255, 244, 196, ${(glow * 0.85).toFixed(3)})`);
        glintGrad.addColorStop(0.5, `rgba(255, 168, 38, ${(glow * 0.35).toFixed(3)})`);
        glintGrad.addColorStop(1, 'rgba(255, 168, 38, 0)');
        ctx.fillStyle = glintGrad;
        ctx.beginPath();
        ctx.arc(cx, creaseY - 16, 18 + glow * 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      peelRafRef.current = window.requestAnimationFrame(drawPeel);
    };

    peelRafRef.current = window.requestAnimationFrame(drawPeel);
    return () => {
      if (peelRafRef.current !== null) {
        window.cancelAnimationFrame(peelRafRef.current);
        peelRafRef.current = null;
      }
    };
  }, [open]);

  const stopHoldLoop = useCallback(() => {
    holdStartRef.current = null;
    if (holdRafRef.current !== null) {
      window.cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    hapticStepRef.current = 0;
    targetBendRef.current = 0;
    setHoldProgress(0);
  }, []);

  const startDropletCanvasLoop = useCallback(() => {
    const canvas = sprayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    // Originate spray right from the compressed orange fold crease on screen
    const peelRect = peelZoneRef.current?.getBoundingClientRect();
    const originX = peelRect ? peelRect.left + peelRect.width * 0.5 : w * 0.5;
    const originY = peelRect ? peelRect.top + peelRect.height * 0.54 : h * 0.48;

    // Directional high-velocity cone jet of 45 refractive citrus oil droplets
    // spraying UPWARD / FORWARD out of the orange crease (angle = -PI/2 ± 0.72 rad)
    const drops: OilBurstDrop[] = [];
    for (let i = 0; i < 45; i++) {
      // Bias slightly tighter near center of cone with full ±0.72 rad spread
      const spread = (Math.random() - 0.5) * 1.44;
      const angle = -Math.PI / 2 + spread;
      const speed = 340 + Math.random() * 640;
      const stuck = i % 3 === 0 || i < 18;
      drops.push({
        x: originX + (Math.random() - 0.5) * 16,
        y: originY + (Math.random() - 0.5) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        radius: stuck ? 4.4 + Math.random() * 7.8 : 2.1 + Math.random() * 4.0,
        alpha: 0.94,
        stuck,
        life: 0,
        maxLife: stuck ? 2.3 + Math.random() * 0.5 : 0.65 + Math.random() * 0.35,
      });
    }
    dropsRef.current = drops;
    sprayFlashRef.current = { x: originX, y: originY - 12, life: 0, maxLife: 0.18 };

    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Brief pressurized citrus mist cone flash at the crease
      if (sprayFlashRef.current) {
        const flash = sprayFlashRef.current;
        flash.life += dt;
        if (flash.life < flash.maxLife) {
          const p = flash.life / flash.maxLife;
          ctx.save();
          ctx.globalAlpha = (1 - p) * 0.48;
          ctx.beginPath();
          ctx.moveTo(flash.x, flash.y);
          const coneLen = 90 + p * 140;
          ctx.arc(flash.x, flash.y, coneLen, -Math.PI / 2 - 0.72, -Math.PI / 2 + 0.72);
          ctx.closePath();
          const coneGrad = ctx.createRadialGradient(
            flash.x,
            flash.y,
            4,
            flash.x,
            flash.y,
            coneLen,
          );
          coneGrad.addColorStop(0, 'rgba(255, 240, 185, 0.92)');
          coneGrad.addColorStop(0.55, 'rgba(255, 168, 38, 0.34)');
          coneGrad.addColorStop(1, 'rgba(255, 130, 10, 0)');
          ctx.fillStyle = coneGrad;
          ctx.fill();
          ctx.restore();
        } else {
          sprayFlashRef.current = null;
        }
      }

      let aliveCount = 0;
      for (const drop of dropsRef.current) {
        drop.life += dt;
        if (drop.life >= drop.maxLife) continue;
        aliveCount += 1;

        if (drop.stuck && drop.life > 0.16) {
          // Splat onto screen glass, slide slightly downward, and evaporate over ~2.5s
          drop.vx *= 0.8;
          drop.vy = Math.min(drop.vy * 0.8 + 14 * dt, 16);
        } else {
          drop.vy += 520 * dt;
          drop.vx *= 0.97;
        }
        drop.x += drop.vx * dt;
        drop.y += drop.vy * dt;

        const progress = drop.life / drop.maxLife;
        const opacity = drop.stuck
          ? (1 - Math.pow(progress, 1.75)) * 0.88
          : (1 - progress) * 0.92;

        ctx.save();
        ctx.globalAlpha = Math.max(0, opacity);

        // Refractive translucent citrus oil lens
        const grad = ctx.createRadialGradient(
          drop.x - drop.radius * 0.28,
          drop.y - drop.radius * 0.28,
          drop.radius * 0.1,
          drop.x,
          drop.y,
          drop.radius,
        );
        grad.addColorStop(0, 'rgba(255, 249, 228, 0.96)');
        grad.addColorStop(0.55, 'rgba(255, 198, 92, 0.46)');
        grad.addColorStop(1, 'rgba(255, 130, 10, 0.72)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(drop.x, drop.y, drop.radius, 0, Math.PI * 2);
        ctx.fill();

        // Crisp rim + specular highlight dot
        ctx.strokeStyle = 'rgba(255, 165, 38, 0.58)';
        ctx.lineWidth = 0.8;
        ctx.stroke();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
        ctx.beginPath();
        ctx.arc(
          drop.x - drop.radius * 0.34,
          drop.y - drop.radius * 0.34,
          Math.max(1, drop.radius * 0.25),
          0,
          Math.PI * 2,
        );
        ctx.fill();
        ctx.restore();
      }

      if (aliveCount > 0 || sprayFlashRef.current) {
        sprayRafRef.current = window.requestAnimationFrame(tick);
      } else {
        sprayRafRef.current = null;
      }
    };

    if (sprayRafRef.current !== null) {
      window.cancelAnimationFrame(sprayRafRef.current);
    }
    sprayRafRef.current = window.requestAnimationFrame(tick);
  }, []);

  const triggerPrankSpray = useCallback(async () => {
    if (triggeredRef.current) return;
    triggeredRef.current = true;
    holdStartRef.current = null;
    if (holdRafRef.current !== null) {
      window.cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    hapticStepRef.current = 0;

    // Snap peel tightly together, then spring recoil open
    setSpraying(true);
    setHoldProgress(1);
    targetBendRef.current = 1.14;
    bendVelRef.current = 4.2;

    window.setTimeout(() => {
      targetBendRef.current = 0;
      setHoldProgress(0);
    }, 150);

    maxBridge.hapticImpact('heavy');
    soundEngine.playOilSpray(1.0);
    startDropletCanvasLoop();

    try {
      const gift = await apiClient.createGift({
        sessionId: sessionId || 'prank_solo',
        type: 'prank',
      });
      const link = maxBridge.isInsideMax() ? gift.deepLink : gift.webShareLink;
      const shareResult = await maxBridge.shareMaxContent({
        text: 'Пшшш! Тебе передали запах Нового года (и чуть-чуть в глаз) 🍊💦',
        link,
      });

      if (shareResult === 'shared') {
        setStatusNote('Пшик отправлен! Можешь пшикнуть ещё или вернуться');
        onPrankSent?.();
      } else {
        setStatusNote('Повторно сожми корочку, чтобы отправить пшик');
      }
    } catch {
      setStatusNote('Не удалось создать ссылку — попробуй ещё раз');
    } finally {
      window.setTimeout(() => {
        triggeredRef.current = false;
        setSpraying(false);
      }, 900);
    }
  }, [onPrankSent, sessionId, startDropletCanvasLoop]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    soundEngine.unlock();
    if (triggeredRef.current) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      // Switch to two-finger pinch tracking
      if (holdRafRef.current !== null) {
        window.cancelAnimationFrame(holdRafRef.current);
        holdRafRef.current = null;
      }
      const pts = Array.from(activePointersRef.current.values());
      pinchStartDistRef.current = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      return;
    }

    if (activePointersRef.current.size === 1) {
      holdStartRef.current = performance.now();
      const step = (now: number) => {
        if (holdStartRef.current === null || triggeredRef.current) return;
        const elapsed = now - holdStartRef.current;
        const ratio = Math.min(1, elapsed / HOLD_DURATION_MS);
        setHoldProgress(ratio);
        targetBendRef.current = ratio;
        updateProgressiveHaptics(ratio);

        if (ratio >= 1) {
          void triggerPrankSpray();
          return;
        }
        holdRafRef.current = window.requestAnimationFrame(step);
      };
      holdRafRef.current = window.requestAnimationFrame(step);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(e.pointerId) || triggeredRef.current) return;
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size >= 2 && pinchStartDistRef.current !== null) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const startDist = Math.max(1, pinchStartDistRef.current);
      const delta = startDist - dist;
      const ratio = dist / startDist;
      const pinchProgress = Math.max(0, Math.min(1, Math.max(delta / 28, (1 - ratio) / 0.22)));
      setHoldProgress(pinchProgress);
      targetBendRef.current = pinchProgress;
      updateProgressiveHaptics(pinchProgress);

      if (delta >= 24 || ratio <= 0.8) {
        void triggerPrankSpray();
      }
    }
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchStartDistRef.current = null;
    }
    if (activePointersRef.current.size === 0 && !triggeredRef.current) {
      stopHoldLoop();
    }
  };

  if (!open) return null;

  const ringRadius = 112;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - holdProgress);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Пшикнуть корочкой"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 40,
        backgroundColor: 'var(--bg-paper)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '22px 22px 26px',
        animation: 'prankOverlayIn 300ms var(--ease-spring) both',
      }}
    >
      {/* Full-screen 2D Canvas for directional 45-droplet oil spray cone */}
      <canvas
        ref={sprayCanvasRef}
        style={{
          position: 'fixed',
          inset: 0,
          width: '100%',
          height: '100%',
          pointerEvents: 'none',
          zIndex: 60,
        }}
      />

      {/* Top instruction */}
      <div style={{ textAlign: 'center', maxWidth: 320 }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 12px',
            borderRadius: 999,
            backgroundColor: 'rgba(255, 107, 0, 0.12)',
            color: 'var(--citrus-signal)',
            fontSize: 12,
            fontWeight: 800,
            letterSpacing: '0.04em',
            marginBottom: 10,
          }}
        >
          ПРАНК-РЕЖИМ
        </div>
        <h2
          style={{
            margin: 0,
            fontSize: 26,
            fontWeight: 800,
            lineHeight: 1.12,
            color: 'var(--ink-primary)',
          }}
        >
          ПШИКНУТЬ КОРОЧКОЙ
        </h2>
        <p
          style={{
            margin: '8px 0 0',
            fontSize: 14,
            color: 'var(--ink-muted)',
            lineHeight: 1.4,
          }}
        >
          Сожми двумя пальцами или зажми корку на полсекунды — и отправь запах Нового года другу в MAX
        </p>
      </div>

      {/* Interactive Live-Bending Peel Canvas + Radial Progress Ring */}
      <div
        ref={peelZoneRef}
        className="touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        style={{
          position: 'relative',
          width: PEEL_CANVAS_SIZE,
          height: PEEL_CANVAS_SIZE,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
        }}
      >
        {/* Crisp radial progress ring */}
        <svg
          width="250"
          height="250"
          viewBox="0 0 250 250"
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 5,
            transform: 'rotate(-90deg)',
            pointerEvents: 'none',
          }}
        >
          <circle
            cx="125"
            cy="125"
            r={ringRadius}
            fill="none"
            stroke="var(--ruler-line)"
            strokeWidth="2"
            strokeDasharray="4 6"
          />
          <circle
            cx="125"
            cy="125"
            r={ringRadius}
            fill="none"
            stroke="var(--citrus-primary)"
            strokeWidth="5"
            strokeLinecap="round"
            strokeDasharray={ringCircumference}
            strokeDashoffset={ringOffset}
            style={{ transition: holdProgress === 0 ? 'stroke-dashoffset 180ms ease' : 'none' }}
          />
        </svg>

        {/* 60fps 2D Canvas dynamically bending tangerine peel strip */}
        <canvas
          ref={peelCanvasRef}
          aria-label="Гибкая мандариновая корочка"
          style={{
            width: PEEL_CANVAS_SIZE,
            height: PEEL_CANVAS_SIZE,
            pointerEvents: 'none',
          }}
        />
      </div>

      {/* Bottom status + Fallback close button */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <div
          style={{
            minHeight: 20,
            fontSize: 13,
            fontWeight: 600,
            color: statusNote ? 'var(--leaf-green)' : 'var(--ink-muted)',
            textAlign: 'center',
          }}
        >
          {spraying
            ? 'Пшшш! Брызги полетели...'
            : statusNote || 'Удерживай 450 мс или сожми двумя пальцами'}
        </div>

        <button
          type="button"
          onClick={onClose}
          style={{
            width: '100%',
            height: 50,
            borderRadius: 999,
            backgroundColor: 'var(--bg-ceramic)',
            border: '1px solid var(--ruler-line)',
            color: 'var(--ink-primary)',
            fontSize: 15,
            fontWeight: 700,
          }}
        >
          ВЕРНУТЬСЯ К ДОЛЬКАМ
        </button>
      </div>

      <style>{`
        @keyframes prankOverlayIn {
          from {
            opacity: 0;
            transform: translateY(32px) scale(0.94);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
      `}</style>
    </div>
  );
};

export default PrankOverlay;
