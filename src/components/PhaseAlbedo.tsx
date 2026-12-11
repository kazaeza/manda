import React, { useCallback, useEffect, useRef, useState } from 'react';
import { soundEngine } from '../audio/soundEngine';
import {
  hapticImpact,
  hapticNotification,
  hapticSelection,
} from '../bridge/maxBridge';
import {
  ASSET_URLS,
  getCachedImage,
  getSpriteDrawSize,
  getStageMetrics,
  loadImage,
  type StageMetrics,
} from '../engine/sceneLayout';
import {
  createInitialTableWisps,
  createPithFibers,
  drawPithFiber,
  drawTableWisps,
  FIBER_COUNT,
  findNearestFiberInCapsule,
  FLICK_MIN_STRETCH_PX,
  FLICK_SPEED_PX_S,
  getFiberMidpoint,
  HAPTIC_STEP_PX,
  HITBOX_CAPSULE_RADIUS,
  PLUCK_DISTANCE_PX,
  pluckFiber,
  remapFibersToStage,
  stepVerletFibers,
  type PithFiber,
  type TableWisp,
} from '../engine/verletFiber';
import type { AlbedoMode, PhaseAlbedoProps } from '../types/game';

const OFFSCREEN_SIZE = 512;
const SHEEN_DURATION_MS = 420;
const COMPLETE_DELAY_MS = 1300;
const CELEBRATION_EXIT_LEAD_MS = 320;
const SKIP_EXIT_DURATION_MS = 300;
const FIBER_FADE_IN_MS = 280;
const CLIMAX_ZOOM_SCALE = 1.18;
const HINT_CYCLE_MS = 1400;
const HINT_FADE_MS = 260;

function easeInOutCubic(t: number): number {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function evalQuadraticBezier(
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  t: number,
): { x: number; y: number } {
  const inv = 1 - t;
  return {
    x: inv * inv * p0x + 2 * inv * t * p1x + t * t * p2x,
    y: inv * inv * p0y + 2 * inv * t * p1y + t * t * p2y,
  };
}

function computeCleanlinessPercent(pluckedCount: number): number {
  if (pluckedCount <= 0) return 0;
  if (pluckedCount >= FIBER_COUNT) return 100;
  // Honor spec & Reference Screen 3: 13/14 displays 96%
  if (pluckedCount === FIBER_COUNT - 1) return 96;
  return Math.round((pluckedCount / FIBER_COUNT) * 100);
}

function formatTimer(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const mm = minutes < 10 ? `0${minutes}` : `${minutes}`;
  const ss = seconds < 10 ? `0${seconds}` : `${seconds}`;
  return `${mm}:${ss}`;
}

/**
 * Rebuild the 14-sector feathered albedo offscreen canvas whenever
 * assets load or any sector's opacity is easing out (220ms easeOutCubic).
 */
function compositeFeatheredAlbedoLayer(
  maskedCanvas: HTMLCanvasElement,
  compositeSource: HTMLCanvasElement,
  fibers: readonly PithFiber[],
): boolean {
  const ctx = maskedCanvas.getContext('2d');
  if (!ctx) return false;

  const size = maskedCanvas.width;
  const half = size * 0.5;
  const wedgeRadius = size * 0.52;

  ctx.clearRect(0, 0, size, size);

  let anyVisible = false;
  ctx.save();
  ctx.fillStyle = '#000000';

  // 5 concentric angular feather bands per sector (pure Canvas 2D, 100% Safari/WebView safe)
  const bandSteps = 5;
  for (let i = 0; i < fibers.length; i++) {
    const f = fibers[i];
    if (f.sectorOpacity <= 0.004) continue;
    anyVisible = true;

    const halfSpan = f.sectorSpan * 0.5;
    const bandAlpha = f.sectorOpacity / bandSteps;

    for (let b = 0; b < bandSteps; b++) {
      // Inner core band is narrower, outer bands overlap adjacent sectors for soft feathering
      const spread = 0.86 + (b / (bandSteps - 1)) * 0.36;
      const startAngle = f.angle - halfSpan * spread;
      const endAngle = f.angle + halfSpan * spread;

      ctx.globalAlpha = bandAlpha;
      ctx.beginPath();
      ctx.moveTo(half, half);
      ctx.arc(half, half, wedgeRadius, startAngle, endAngle);
      ctx.closePath();
      ctx.fill();
    }
  }

  if (anyVisible) {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(compositeSource, 0, 0, size, size);
  }

  ctx.restore();
  return anyVisible;
}

export const PhaseAlbedo: React.FC<PhaseAlbedoProps> = ({ onAlbedoComplete }) => {
  const [mode, setMode] = useState<AlbedoMode>('timed');
  const [pluckedCount, setPluckedCount] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [isComplete, setIsComplete] = useState(false);
  const [entered, setEntered] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [isDraggingFiber, setIsDraggingFiber] = useState(false);
  const [hintDismissed, setHintDismissed] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const loupeGroupRef = useRef<SVGGElement | null>(null);
  const loupeBadgeRef = useRef<HTMLDivElement | null>(null);
  const hintGlowPathRef = useRef<SVGPathElement | null>(null);
  const hintArrowPathRef = useRef<SVGPathElement | null>(null);
  const hintArrowHeadRef = useRef<SVGPathElement | null>(null);
  const hintAnchorRingRef = useRef<SVGCircleElement | null>(null);
  const hintRippleRef = useRef<SVGCircleElement | null>(null);
  const hintFingerGroupRef = useRef<SVGGElement | null>(null);
  const hintPillRef = useRef<HTMLDivElement | null>(null);
  const hintStartMsRef = useRef<number | null>(null);
  const hintDismissedRef = useRef(false);

  const modeRef = useRef<AlbedoMode>(mode);
  modeRef.current = mode;

  const onCompleteRef = useRef(onAlbedoComplete);
  onCompleteRef.current = onAlbedoComplete;

  const completedGuardRef = useRef(false);
  const exitingRef = useRef(false);
  const exitStartMsRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const completionTimerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(Date.now());

  // Mutable 60fps simulation refs (zero React re-renders during drag/animation)
  const metricsRef = useRef<StageMetrics>(getStageMetrics(390, 560));
  const fibersRef = useRef<PithFiber[]>([]);
  const wispsRef = useRef<TableWisp[]>(createInitialTableWisps());

  const imagesRef = useRef<{
    gloss: HTMLImageElement | null;
    albedoBase: HTMLImageElement | null;
    albedoOverlay: HTMLImageElement | null;
  }>({
    gloss: getCachedImage(ASSET_URLS.gloss100) ?? null,
    albedoBase: getCachedImage(ASSET_URLS.albedoBase) ?? null,
    albedoOverlay: getCachedImage(ASSET_URLS.albedoOverlay) ?? null,
  });

  // Offscreen canvases for zero-GC-churn sector masking
  const albedoSourceCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const albedoMaskedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const albedoSourceReadyRef = useRef(false);
  const albedoMaskDirtyRef = useRef(true);
  const anySectorVisibleRef = useRef(true);

  // Camera spring state (1.0 -> 1.18 at 13/14 -> 1.0 at 14/14)
  const cameraRef = useRef({
    scale: 1,
    scaleVel: 0,
    targetScale: 1,
    offsetX: 0,
    offsetXVel: 0,
    targetOffsetX: 0,
    offsetY: 0,
    offsetYVel: 0,
    targetOffsetY: 0,
  });

  // Active drag state
  const dragRef = useRef<{
    pointerId: number | null;
    fiberId: number | null;
    screenX: number;
    screenY: number;
    worldX: number;
    worldY: number;
    grabStartWorldX: number;
    grabStartWorldY: number;
    prevWorldX: number;
    prevWorldY: number;
    prevMoveMs: number;
    speedPxPerSec: number;
    lastHapticStep: number;
    stretchPx: number;
  }>({
    pointerId: null,
    fiberId: null,
    screenX: 0,
    screenY: 0,
    worldX: 0,
    worldY: 0,
    grabStartWorldX: 0,
    grabStartWorldY: 0,
    prevWorldX: 0,
    prevWorldY: 0,
    prevMoveMs: 0,
    speedPxPerSec: 0,
    lastHapticStep: 0,
    stretchPx: 0,
  });

  // 100% diagonal gloss sheen start timestamp
  const sheenStartMsRef = useRef<number | null>(null);
  const pluckedCountRef = useRef(0);

  const cleanliness = computeCleanlinessPercent(pluckedCount);
  const isClimax = pluckedCount === FIBER_COUNT - 1 && !isComplete;
  const showSkipValve = cleanliness >= 70 && !isComplete;
  const isHighCleanliness = cleanliness >= 90;
  const showOnboardingCue =
    pluckedCount === 0 && !isDraggingFiber && !isComplete && !exiting;

  // Fade out and permanently unmount Phase 2 onboarding overlay after first pluck
  useEffect(() => {
    if (pluckedCount >= 1 && !hintDismissedRef.current) {
      hintDismissedRef.current = true;
      const timer = window.setTimeout(() => {
        setHintDismissed(true);
      }, HINT_FADE_MS + 40);
      return () => window.clearTimeout(timer);
    }
  }, [pluckedCount]);

  // Trigger choreographed HUD entrance after initial alignment-locked paint
  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setEntered(true);
      });
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, []);

  // Timer tick (250ms interval, freezes once complete or exiting)
  useEffect(() => {
    if (isComplete || exiting) return;
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - startTimeRef.current);
    }, 250);
    return () => window.clearInterval(id);
  }, [exiting, isComplete]);

  // Clean up choreography timers on unmount
  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
      if (completionTimerRef.current !== null) {
        window.clearTimeout(completionTimerRef.current);
      }
    };
  }, []);

  // Build offscreen albedo source composite once images arrive
  const rebuildAlbedoSource = useCallback(() => {
    const baseImg = imagesRef.current.albedoBase;
    const overlayImg = imagesRef.current.albedoOverlay;
    if (!baseImg && !overlayImg) return;

    if (!albedoSourceCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = OFFSCREEN_SIZE;
      c.height = OFFSCREEN_SIZE;
      albedoSourceCanvasRef.current = c;
    }
    if (!albedoMaskedCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = OFFSCREEN_SIZE;
      c.height = OFFSCREEN_SIZE;
      albedoMaskedCanvasRef.current = c;
    }

    const srcCtx = albedoSourceCanvasRef.current.getContext('2d');
    if (!srcCtx) return;

    srcCtx.clearRect(0, 0, OFFSCREEN_SIZE, OFFSCREEN_SIZE);
    if (baseImg) {
      srcCtx.drawImage(baseImg, 0, 0, OFFSCREEN_SIZE, OFFSCREEN_SIZE);
    }
    if (overlayImg) {
      srcCtx.save();
      srcCtx.globalAlpha = 0.52;
      srcCtx.drawImage(overlayImg, 0, 0, OFFSCREEN_SIZE, OFFSCREEN_SIZE);
      srcCtx.restore();
    }

    albedoSourceReadyRef.current = true;
    albedoMaskDirtyRef.current = true;
  }, []);

  // Preload Phase 2 assets
  useEffect(() => {
    let mounted = true;
    rebuildAlbedoSource();

    void Promise.allSettled([
      loadImage(ASSET_URLS.gloss100).then((img) => {
        if (!mounted) return;
        imagesRef.current.gloss = img;
      }),
      loadImage(ASSET_URLS.albedoBase).then((img) => {
        if (!mounted) return;
        imagesRef.current.albedoBase = img;
        rebuildAlbedoSource();
      }),
      loadImage(ASSET_URLS.albedoOverlay).then((img) => {
        if (!mounted) return;
        imagesRef.current.albedoOverlay = img;
        rebuildAlbedoSource();
      }),
    ]);

    return () => {
      mounted = false;
    };
  }, [rebuildAlbedoSource]);

  // Helper: screen CSS coords -> world canvas coords (accounting for zoom camera)
  const screenToWorld = useCallback((sx: number, sy: number) => {
    const m = metricsRef.current;
    const cam = cameraRef.current;
    const cx = m.fruitCenterX;
    const cy = m.fruitCenterY;
    return {
      x: (sx - cx) / cam.scale + cx - cam.offsetX,
      y: (sy - cy) / cam.scale + cy - cam.offsetY,
    };
  }, []);

  // Trigger final completion callback safely once
  const triggerComplete = useCallback(
    (perfection100: boolean, skipped: boolean) => {
      if (completedGuardRef.current) return;
      completedGuardRef.current = true;
      const durationMs = Math.max(0, Date.now() - startTimeRef.current);
      onCompleteRef.current({
        perfection100,
        skipped,
        durationMs,
        mode: modeRef.current,
      });
    },
    [],
  );

  // Handle plucking a fiber
  const handleFiberPlucked = useCallback(
    (fiber: PithFiber, pullWorldX: number, pullWorldY: number, nowMs: number) => {
      if (fiber.state !== 'attached') return;

      pluckFiber(fiber, pullWorldX, pullWorldY, nowMs);
      albedoMaskDirtyRef.current = true;

      hapticImpact('light');
      soundEngine.playPluck();

      const nextCount = pluckedCountRef.current + 1;
      pluckedCountRef.current = nextCount;
      setPluckedCount(nextCount);

      const m = metricsRef.current;
      const cam = cameraRef.current;

      if (nextCount === FIBER_COUNT - 1) {
        // 96% climax: spring-zoom to 1.18x toward the last remaining fiber
        const remaining = fibersRef.current.find((f) => f.state === 'attached');
        if (remaining) {
          const mid = getFiberMidpoint(remaining);
          cam.targetScale = CLIMAX_ZOOM_SCALE;
          cam.targetOffsetX = (m.fruitCenterX - mid.x) * 0.44;
          cam.targetOffsetY = (m.fruitCenterY - mid.y) * 0.44;
        }
      } else if (nextCount >= FIBER_COUNT) {
        // 100% Gloss Finale!
        cam.targetScale = 1;
        cam.targetOffsetX = 0;
        cam.targetOffsetY = 0;
        sheenStartMsRef.current = nowMs;

        setIsComplete(true);
        setElapsedMs(Date.now() - startTimeRef.current);

        hapticNotification('success');
        soundEngine.playGlossDing();

        if (exitTimerRef.current !== null) {
          window.clearTimeout(exitTimerRef.current);
        }
        exitTimerRef.current = window.setTimeout(() => {
          exitingRef.current = true;
          exitStartMsRef.current = performance.now();
          setExiting(true);
        }, Math.max(0, COMPLETE_DELAY_MS - CELEBRATION_EXIT_LEAD_MS));

        if (completionTimerRef.current !== null) {
          window.clearTimeout(completionTimerRef.current);
        }
        completionTimerRef.current = window.setTimeout(() => {
          triggerComplete(true, false);
        }, COMPLETE_DELAY_MS);
      }
    },
    [triggerComplete],
  );

  // Main ResizeObserver + 60fps requestAnimationFrame loop
  useEffect(() => {
    const stageEl = stageRef.current;
    const canvas = canvasRef.current;
    if (!stageEl || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const syncStageSize = () => {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;

      const prev = metricsRef.current;
      const next = getStageMetrics(rect.width, rect.height);
      metricsRef.current = next;

      canvas.width = Math.round(next.width * next.dpr);
      canvas.height = Math.round(next.height * next.dpr);
      canvas.style.width = `${next.width}px`;
      canvas.style.height = `${next.height}px`;

      const nextRadius = next.fruitDiameter * 0.5;
      if (fibersRef.current.length === 0) {
        fibersRef.current = createPithFibers(
          next.fruitCenterX,
          next.fruitCenterY,
          nextRadius,
        );
      } else {
        remapFibersToStage(
          fibersRef.current,
          prev.fruitCenterX,
          prev.fruitCenterY,
          prev.fruitDiameter * 0.5,
          next.fruitCenterX,
          next.fruitCenterY,
          nextRadius,
        );

        // Keep 96% zoom target aligned after resize
        if (pluckedCountRef.current === FIBER_COUNT - 1) {
          const remaining = fibersRef.current.find((f) => f.state === 'attached');
          if (remaining) {
            const mid = getFiberMidpoint(remaining);
            cameraRef.current.targetOffsetX = (next.fruitCenterX - mid.x) * 0.44;
            cameraRef.current.targetOffsetY = (next.fruitCenterY - mid.y) * 0.44;
          }
        }
      }
    };

    syncStageSize();

    const resizeObserver = new ResizeObserver(syncStageSize);
    resizeObserver.observe(stageEl);

    let rafId = 0;
    let lastMs = performance.now();
    let entranceStartMs: number | null = null;

    const renderFrame = (nowMs: number) => {
      if (entranceStartMs === null) {
        entranceStartMs = nowMs;
      }
      const entranceP = Math.min(1, Math.max(0, (nowMs - entranceStartMs) / FIBER_FADE_IN_MS));
      const fiberEntranceAlpha = 1 - (1 - entranceP) * (1 - entranceP);
      const wispExitAlpha =
        exitStartMsRef.current !== null
          ? Math.max(0, 1 - Math.max(0, nowMs - exitStartMsRef.current) / 220)
          : 1;
      const dtSec = Math.min((nowMs - lastMs) / 1000, 0.033);
      lastMs = nowMs;

      const m = metricsRef.current;
      const cam = cameraRef.current;
      const drag = dragRef.current;
      const fibers = fibersRef.current;

      // 1. Update damped spring camera (stiffness 180, damping 19)
      const stiffness = 180;
      const damping = 19;

      const sForce = (cam.targetScale - cam.scale) * stiffness;
      cam.scaleVel = (cam.scaleVel + sForce * dtSec) * Math.exp(-damping * dtSec);
      cam.scale += cam.scaleVel * dtSec;

      const xForce = (cam.targetOffsetX - cam.offsetX) * stiffness;
      cam.offsetXVel = (cam.offsetXVel + xForce * dtSec) * Math.exp(-damping * dtSec);
      cam.offsetX += cam.offsetXVel * dtSec;

      const yForce = (cam.targetOffsetY - cam.offsetY) * stiffness;
      cam.offsetYVel = (cam.offsetYVel + yForce * dtSec) * Math.exp(-damping * dtSec);
      cam.offsetY += cam.offsetYVel * dtSec;

      // 2. Step Verlet fibers & sector opacity fades
      const sectorChanged = stepVerletFibers(
        fibers,
        dtSec,
        nowMs,
        drag.fiberId,
        drag.worldX,
        drag.worldY,
        m.height,
      );
      if (sectorChanged) {
        albedoMaskDirtyRef.current = true;
      }

      // 3. Re-composite offscreen feathered albedo layer only when dirty
      if (
        albedoMaskDirtyRef.current &&
        albedoSourceReadyRef.current &&
        albedoMaskedCanvasRef.current &&
        albedoSourceCanvasRef.current
      ) {
        anySectorVisibleRef.current = compositeFeatheredAlbedoLayer(
          albedoMaskedCanvasRef.current,
          albedoSourceCanvasRef.current,
          fibers,
        );
        albedoMaskDirtyRef.current = false;
      }

      // 4. Clear & setup DPR + camera transform
      ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
      ctx.clearRect(0, 0, m.width, m.height);

      const cx = m.fruitCenterX;
      const cy = m.fruitCenterY;
      const fruitRadius = m.fruitDiameter * 0.5;
      const drawSize = getSpriteDrawSize(m.fruitDiameter);
      const drawX = cx - drawSize * 0.5;
      const drawY = cy - drawSize * 0.5;

      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(cam.scale, cam.scale);
      ctx.translate(-cx + cam.offsetX, -cy + cam.offsetY);

      // --- LAYER 1: Studio contact shadow + hyper-glossy wet mandarin ---
      ctx.save();
      const shadowGrad = ctx.createRadialGradient(
        cx + fruitRadius * 0.09,
        cy + fruitRadius * 0.12,
        fruitRadius * 0.3,
        cx + fruitRadius * 0.09,
        cy + fruitRadius * 0.12,
        fruitRadius * 1.12,
      );
      shadowGrad.addColorStop(0, 'rgba(34, 28, 22, 0.22)');
      shadowGrad.addColorStop(0.68, 'rgba(34, 28, 22, 0.10)');
      shadowGrad.addColorStop(1, 'rgba(34, 28, 22, 0)');
      ctx.fillStyle = shadowGrad;
      ctx.beginPath();
      ctx.ellipse(
        cx + fruitRadius * 0.09,
        cy + fruitRadius * 0.14,
        fruitRadius * 1.06,
        fruitRadius * 1.01,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
      ctx.restore();

      const glossImg = imagesRef.current.gloss;
      if (glossImg) {
        ctx.drawImage(glossImg, drawX, drawY, drawSize, drawSize);
      } else {
        // Fallback citrus circle while WebP loads
        const fallbackGrad = ctx.createRadialGradient(
          cx - fruitRadius * 0.28,
          cy - fruitRadius * 0.28,
          fruitRadius * 0.1,
          cx,
          cy,
          fruitRadius,
        );
        fallbackGrad.addColorStop(0, '#FFB347');
        fallbackGrad.addColorStop(0.55, '#FF7A00');
        fallbackGrad.addColorStop(1, '#E55300');
        ctx.fillStyle = fallbackGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, fruitRadius, 0, Math.PI * 2);
        ctx.fill();
      }

      // --- LAYER 2: 14 Feathered Radial Albedo Sectors ---
      if (
        albedoSourceReadyRef.current &&
        anySectorVisibleRef.current &&
        albedoMaskedCanvasRef.current
      ) {
        ctx.drawImage(
          albedoMaskedCanvasRef.current,
          drawX,
          drawY,
          drawSize,
          drawSize,
        );
      }

      // --- LAYER 3A: Ceramic table resting wisps below-right ---
      const wispAlphaMult = fiberEntranceAlpha * wispExitAlpha;
      if (wispAlphaMult > 0.01) {
        const wisps = wispsRef.current;
        const savedWispAlphas = wisps.map((w) => w.alpha);
        for (let i = 0; i < wisps.length; i++) {
          wisps[i].alpha = savedWispAlphas[i] * wispAlphaMult;
        }
        drawTableWisps(ctx, wisps, cx, cy, fruitRadius);
        for (let i = 0; i < wisps.length; i++) {
          wisps[i].alpha = savedWispAlphas[i];
        }
      }

      // --- LAYER 3B: 14 Verlet pith fibers (softly fade in 0 -> 1 over 280ms) ---
      if (fiberEntranceAlpha > 0.01) {
        const highlightLast = pluckedCountRef.current === FIBER_COUNT - 1;
        for (let i = 0; i < fibers.length; i++) {
          const fiber = fibers[i];
          if (fiber.state === 'gone') continue;
          const savedAlpha = fiber.alpha;
          fiber.alpha = savedAlpha * fiberEntranceAlpha;
          drawPithFiber(ctx, fiber, highlightLast && fiber.state === 'attached');
          fiber.alpha = savedAlpha;
        }
      }

      // --- 100% Gloss Finale: 420ms diagonal specular highlight sheen ---
      if (sheenStartMsRef.current !== null) {
        const elapsed = nowMs - sheenStartMsRef.current;
        if (elapsed <= SHEEN_DURATION_MS) {
          const p = elapsed / SHEEN_DURATION_MS;
          ctx.save();
          ctx.beginPath();
          ctx.arc(cx, cy, fruitRadius * 0.99, 0, Math.PI * 2);
          ctx.clip();

          const sweepSpan = fruitRadius * 3.1;
          const sweepPos = -sweepSpan * 0.5 + p * sweepSpan;
          ctx.translate(cx, cy);
          ctx.rotate(-Math.PI * 0.22);

          const sheenWidth = fruitRadius * 0.62;
          const grad = ctx.createLinearGradient(
            sweepPos - sheenWidth,
            0,
            sweepPos + sheenWidth,
            0,
          );
          grad.addColorStop(0, 'rgba(255, 255, 255, 0)');
          grad.addColorStop(0.35, 'rgba(255, 250, 240, 0.28)');
          grad.addColorStop(0.5, 'rgba(255, 255, 255, 0.78)');
          grad.addColorStop(0.65, 'rgba(255, 250, 240, 0.28)');
          grad.addColorStop(1, 'rgba(255, 255, 255, 0)');

          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = grad;
          ctx.fillRect(
            sweepPos - sheenWidth,
            -fruitRadius * 1.4,
            sheenWidth * 2,
            fruitRadius * 2.8,
          );
          ctx.restore();
        } else {
          sheenStartMsRef.current = null;
        }
      }

      ctx.restore(); // End camera world transform

      // --- Screen-space Concentric Target Rings around pointer while dragging ---
      if (drag.fiberId !== null) {
        const tension = Math.min(1, drag.stretchPx / PLUCK_DISTANCE_PX);
        const sx = drag.screenX;
        const sy = drag.screenY;

        ctx.save();
        // Outer subtle pulse ring
        ctx.beginPath();
        ctx.arc(sx, sy, 33 + tension * 5, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(242, 92, 5, ${0.28 + tension * 0.22})`;
        ctx.lineWidth = 1.25;
        ctx.stroke();

        // Middle crisp citrus signal ring
        ctx.beginPath();
        ctx.arc(sx, sy, 22 + tension * 2.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#F25C05';
        ctx.lineWidth = 1.6;
        ctx.stroke();

        // Inner dark precision ring
        ctx.beginPath();
        ctx.arc(sx, sy, 8.5, 0, Math.PI * 2);
        ctx.strokeStyle = '#27272A';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }

      // --- Sync Phase 2 onboarding ghost-pull overlay (pluckedCount === 0, zero re-renders) ---
      if (!hintDismissedRef.current && pluckedCountRef.current === 0) {
        const primaryFiber =
          fibers.find((f) => f.id === 1 && f.state === 'attached') ??
          fibers.find((f) => f.state === 'attached');

        if (primaryFiber) {
          const belly = primaryFiber.nodes[3] ?? primaryFiber.nodes[0];
          const tip = primaryFiber.nodes[primaryFiber.nodes.length - 1];
          const startW = {
            x: (belly.x + tip.x) * 0.5,
            y: (belly.y + tip.y) * 0.5,
          };

          const rx = tip.x - cx;
          const ry = tip.y - cy;
          const rLen = Math.hypot(rx, ry) || 1;
          const ux = rx / rLen;
          const uy = ry / rLen;

          const outReach = Math.min(54, Math.max(40, fruitRadius * 0.44));
          const endW = {
            x: cx + ux * (fruitRadius + outReach),
            y: cy + uy * (fruitRadius + outReach),
          };

          const px = -uy;
          const py = ux;
          const bend = primaryFiber.curveDir * 11;
          const ctrlW = {
            x: (startW.x + endW.x) * 0.5 + px * bend,
            y: (startW.y + endW.y) * 0.5 + py * bend,
          };

          const s0 = {
            x: (startW.x + cam.offsetX - cx) * cam.scale + cx,
            y: (startW.y + cam.offsetY - cy) * cam.scale + cy,
          };
          const s1 = {
            x: (ctrlW.x + cam.offsetX - cx) * cam.scale + cx,
            y: (ctrlW.y + cam.offsetY - cy) * cam.scale + cy,
          };
          const s2 = {
            x: (endW.x + cam.offsetX - cx) * cam.scale + cx,
            y: (endW.y + cam.offsetY - cy) * cam.scale + cy,
          };

          const curvePath = `M ${s0.x.toFixed(1)} ${s0.y.toFixed(1)} Q ${s1.x.toFixed(1)} ${s1.y.toFixed(1)} ${s2.x.toFixed(1)} ${s2.y.toFixed(1)}`;
          if (hintGlowPathRef.current) {
            hintGlowPathRef.current.setAttribute('d', curvePath);
          }
          if (hintArrowPathRef.current) {
            hintArrowPathRef.current.setAttribute('d', curvePath);
            const dashOffset = -((nowMs * 0.026) % 22);
            hintArrowPathRef.current.setAttribute(
              'stroke-dashoffset',
              dashOffset.toFixed(1),
            );
          }

          if (hintArrowHeadRef.current) {
            const tx = s2.x - s1.x;
            const ty = s2.y - s1.y;
            const tLen = Math.hypot(tx, ty) || 1;
            const tux = tx / tLen;
            const tuy = ty / tLen;
            const headLen = 9;
            const headHalfW = 5.5;
            const blx = s2.x - tux * headLen - tuy * headHalfW;
            const bly = s2.y - tuy * headLen + tux * headHalfW;
            const brx = s2.x - tux * headLen + tuy * headHalfW;
            const bry = s2.y - tuy * headLen - tux * headHalfW;
            hintArrowHeadRef.current.setAttribute(
              'd',
              `M ${blx.toFixed(1)} ${bly.toFixed(1)} L ${s2.x.toFixed(1)} ${s2.y.toFixed(1)} L ${brx.toFixed(1)} ${bry.toFixed(1)}`,
            );
          }

          if (hintStartMsRef.current === null) {
            hintStartMsRef.current = nowMs;
          }
          const cycleU =
            ((nowMs - hintStartMsRef.current) % HINT_CYCLE_MS) / HINT_CYCLE_MS;

          if (hintAnchorRingRef.current) {
            hintAnchorRingRef.current.setAttribute('cx', s0.x.toFixed(1));
            hintAnchorRingRef.current.setAttribute('cy', s0.y.toFixed(1));
            const anchorOpacity = 0.45 + 0.25 * Math.sin(cycleU * Math.PI * 2);
            hintAnchorRingRef.current.setAttribute(
              'opacity',
              anchorOpacity.toFixed(2),
            );
          }

          if (hintRippleRef.current) {
            hintRippleRef.current.setAttribute('cx', s0.x.toFixed(1));
            hintRippleRef.current.setAttribute('cy', s0.y.toFixed(1));
            if (cycleU < 0.36) {
              const rp = cycleU / 0.36;
              hintRippleRef.current.setAttribute('r', (9 + rp * 19).toFixed(1));
              hintRippleRef.current.setAttribute(
                'opacity',
                (0.75 * (1 - rp)).toFixed(2),
              );
            } else {
              hintRippleRef.current.setAttribute('opacity', '0');
            }
          }

          if (hintFingerGroupRef.current) {
            const glideT =
              cycleU < 0.16
                ? 0
                : cycleU > 0.84
                  ? 1
                  : easeInOutCubic((cycleU - 0.16) / 0.68);
            const fingerOpacity =
              cycleU < 0.1
                ? cycleU / 0.1
                : cycleU > 0.82
                  ? Math.max(0, 1 - (cycleU - 0.82) / 0.18)
                  : 1;
            const fingerScale =
              cycleU < 0.16 ? 1.08 - 0.12 * (cycleU / 0.16) : 0.96;
            const fPos = evalQuadraticBezier(
              s0.x,
              s0.y,
              s1.x,
              s1.y,
              s2.x,
              s2.y,
              glideT,
            );
            hintFingerGroupRef.current.setAttribute(
              'transform',
              `translate(${fPos.x.toFixed(1)}, ${fPos.y.toFixed(1)}) scale(${fingerScale.toFixed(3)})`,
            );
            hintFingerGroupRef.current.setAttribute(
              'opacity',
              fingerOpacity.toFixed(2),
            );
          }

          if (hintPillRef.current) {
            const pillW = hintPillRef.current.offsetWidth || 200;
            const pillH = hintPillRef.current.offsetHeight || 30;
            const pillX = Math.max(
              10,
              Math.min(s2.x - pillW - 18, m.width - pillW - 10),
            );
            const pillY = Math.max(
              8,
              Math.min(s2.y - 8, cy - fruitRadius - pillH - 14),
            );
            hintPillRef.current.style.transform = `translate3d(${pillX.toFixed(1)}px, ${pillY.toFixed(1)}px, 0)`;
            hintPillRef.current.style.visibility = 'visible';
          }
        }
      }

      // --- Sync 96% SVG Jeweler's Loupe Reticle position directly (zero React re-renders) ---
      if (pluckedCountRef.current === FIBER_COUNT - 1) {
        const lastFiber = fibers.find((f) => f.state === 'attached');
        if (lastFiber) {
          const mid = getFiberMidpoint(lastFiber);
          const screenX = (mid.x + cam.offsetX - cx) * cam.scale + cx;
          const screenY = (mid.y + cam.offsetY - cy) * cam.scale + cy;

          if (loupeGroupRef.current) {
            loupeGroupRef.current.setAttribute(
              'transform',
              `translate(${screenX.toFixed(1)}, ${screenY.toFixed(1)})`,
            );
            loupeGroupRef.current.style.visibility = 'visible';
          }
          if (loupeBadgeRef.current) {
            const placeLeft = screenX > m.width - 155;
            const badgeX = placeLeft
              ? Math.max(12, screenX - 166)
              : Math.min(m.width - 134, screenX + 44);
            const badgeY = Math.max(12, Math.min(m.height - 42, screenY + 14));
            loupeBadgeRef.current.style.transform = `translate3d(${badgeX.toFixed(1)}px, ${badgeY.toFixed(1)}px, 0)`;
            loupeBadgeRef.current.style.visibility = 'visible';
          }
        }
      }

      rafId = window.requestAnimationFrame(renderFrame);
    };

    rafId = window.requestAnimationFrame(renderFrame);

    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
    };
  }, []);

  // Pointer handlers on the interactive canvas
  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      // Synchronous audio unlock on first user gesture (iOS Safari / MAX WebView)
      soundEngine.unlock();

      if (
        completedGuardRef.current ||
        exitingRef.current ||
        pluckedCountRef.current >= FIBER_COUNT
      ) {
        return;
      }

      const canvas = canvasRef.current;
      if (!canvas) return;

      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = screenToWorld(sx, sy);

      // Scale capsule hitbox slightly inverse to zoom so 44px CSS touch target stays exact
      const worldCapsuleRadius = HITBOX_CAPSULE_RADIUS / cameraRef.current.scale;
      const hitFiber = findNearestFiberInCapsule(
        fibersRef.current,
        world.x,
        world.y,
        worldCapsuleRadius,
      );

      if (!hitFiber) return;

      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer capture is unsupported
      }

      const drag = dragRef.current;
      drag.pointerId = e.pointerId;
      drag.fiberId = hitFiber.id;
      drag.screenX = sx;
      drag.screenY = sy;
      drag.worldX = world.x;
      drag.worldY = world.y;
      drag.grabStartWorldX = world.x;
      drag.grabStartWorldY = world.y;
      drag.prevWorldX = world.x;
      drag.prevWorldY = world.y;
      drag.prevMoveMs = performance.now();
      drag.speedPxPerSec = 0;
      drag.lastHapticStep = 0;
      drag.stretchPx = 0;
      setIsDraggingFiber(true);
    },
    [screenToWorld],
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      if (exitingRef.current || completedGuardRef.current) return;
      const drag = dragRef.current;
      if (drag.pointerId !== e.pointerId || drag.fiberId === null) return;

      const canvas = canvasRef.current;
      if (!canvas) return;

      const fiber = fibersRef.current.find((f) => f.id === drag.fiberId);
      if (!fiber || fiber.state !== 'attached') {
        drag.pointerId = null;
        drag.fiberId = null;
        return;
      }

      const rect = canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const world = screenToWorld(sx, sy);

      const nowMs = performance.now();
      const dtSec = Math.max((nowMs - drag.prevMoveMs) / 1000, 0.001);
      const stepDist = Math.hypot(
        world.x - drag.prevWorldX,
        world.y - drag.prevWorldY,
      );
      const instantSpeed = stepDist / dtSec;
      drag.speedPxPerSec = drag.speedPxPerSec * 0.45 + instantSpeed * 0.55;

      drag.screenX = sx;
      drag.screenY = sy;
      drag.prevWorldX = world.x;
      drag.prevWorldY = world.y;
      drag.prevMoveMs = nowMs;
      drag.worldX = world.x;
      drag.worldY = world.y;

      const p0 = fiber.nodes[0];
      const distFromAnchor = Math.hypot(world.x - p0.x, world.y - p0.y);
      const pullDelta = Math.hypot(
        world.x - drag.grabStartWorldX,
        world.y - drag.grabStartWorldY,
      );
      drag.stretchPx = pullDelta;

      // Haptic selection click every 12px of stretch beyond 12px
      if (pullDelta > HAPTIC_STEP_PX) {
        const step = Math.floor((pullDelta - HAPTIC_STEP_PX) / HAPTIC_STEP_PX) + 1;
        if (step > drag.lastHapticStep) {
          drag.lastHapticStep = step;
          hapticSelection();
        }
      }

      // Pluck threshold: stretched > 55px (and beyond 55px from anchor, or full 64px pull)
      // OR fast flick > 700px/s after > 36px stretch
      const thresholdReached =
        (pullDelta > PLUCK_DISTANCE_PX && distFromAnchor > PLUCK_DISTANCE_PX) ||
        pullDelta > PLUCK_DISTANCE_PX + 12 ||
        (drag.speedPxPerSec > FLICK_SPEED_PX_S &&
          pullDelta > FLICK_MIN_STRETCH_PX);

      if (thresholdReached) {
        drag.pointerId = null;
        drag.fiberId = null;
        drag.stretchPx = 0;
        setIsDraggingFiber(false);
        handleFiberPlucked(fiber, world.x, world.y, nowMs);
      }
    },
    [handleFiberPlucked, screenToWorld],
  );

  const handlePointerUpOrCancel = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      if (drag.pointerId !== e.pointerId) return;

      const canvas = canvasRef.current;
      if (canvas) {
        try {
          if (canvas.hasPointerCapture(e.pointerId)) {
            canvas.releasePointerCapture(e.pointerId);
          }
        } catch {
          // Ignore
        }
      }

      drag.pointerId = null;
      drag.fiberId = null;
      drag.stretchPx = 0;
      drag.lastHapticStep = 0;
      setIsDraggingFiber(false);
    },
    [],
  );

  const handleSkipToSlices = useCallback(() => {
    if (completedGuardRef.current || exitingRef.current || isComplete) return;
    soundEngine.unlock();
    hapticImpact('light');

    exitingRef.current = true;
    exitStartMsRef.current = performance.now();
    setExiting(true);

    // Cancel any active drag and recenter camera cleanly if zoomed at 96%
    dragRef.current.pointerId = null;
    dragRef.current.fiberId = null;
    dragRef.current.stretchPx = 0;
    setIsDraggingFiber(false);
    cameraRef.current.targetScale = 1;
    cameraRef.current.targetOffsetX = 0;
    cameraRef.current.targetOffsetY = 0;

    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (completionTimerRef.current !== null) {
      window.clearTimeout(completionTimerRef.current);
      completionTimerRef.current = null;
    }

    completionTimerRef.current = window.setTimeout(() => {
      triggerComplete(false, true);
    }, SKIP_EXIT_DURATION_MS);
  }, [isComplete, triggerComplete]);

  return (
    <section
      data-theme="ceramic"
      aria-label="Ощипывание белых ниточек альбедо"
      style={{
        position: 'relative',
        flex: 1,
        width: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        backgroundColor: 'transparent',
        color: 'var(--ink-primary, #18181B)',
        overflow: 'hidden',
      }}
    >
      {/* Top Engineering Ruler HUD */}
      <header
        style={{
          width: '100%',
          flexShrink: 0,
          userSelect: 'none',
          WebkitUserSelect: 'none',
          opacity: exiting ? 0 : entered ? 1 : 0,
          transform: exiting
            ? 'translateY(-28px)'
            : entered
              ? 'translateY(0)'
              : 'translateY(-24px)',
          transition: exiting
            ? 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease'
            : 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 340ms cubic-bezier(0.22, 1, 0.36, 1)',
          pointerEvents: exiting ? 'none' : 'auto',
          willChange: 'transform, opacity',
        }}
      >
        {/* Top 1px millimeter ruler SVG (ticks descending) */}
        <svg
          width="100%"
          height="12"
          aria-hidden="true"
          style={{ display: 'block', overflow: 'visible' }}
        >
          <defs>
            <pattern
              id="albedo-ruler-top"
              width="50"
              height="12"
              patternUnits="userSpaceOnUse"
            >
              <line x1="0.5" y1="0" x2="0.5" y2="11" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="10.5" y1="0" x2="10.5" y2="5" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="20.5" y1="0" x2="20.5" y2="5" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="25.5" y1="0" x2="25.5" y2="8" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="30.5" y1="0" x2="30.5" y2="5" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="40.5" y1="0" x2="40.5" y2="5" stroke="#D8D3C8" strokeWidth="1" />
            </pattern>
          </defs>
          <line
            x1="0"
            y1="0.5"
            x2="100%"
            y2="0.5"
            stroke="#D8D3C8"
            strokeWidth="1"
          />
          <rect width="100%" height="12" fill="url(#albedo-ruler-top)" />
        </svg>

        {/* Metrics + Mode Toggle Row */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            padding: '7px 16px 6px',
            minHeight: 40,
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'baseline',
              gap: 14,
              minWidth: 0,
            }}
          >
            <span
              className="tabular-nums"
              style={{
                fontSize: 13.5,
                fontWeight: 700,
                letterSpacing: '0.03em',
                color: isHighCleanliness
                  ? 'var(--citrus-signal, #F25C05)'
                  : 'var(--ink-primary, #18181B)',
                transition: 'color 220ms ease',
                whiteSpace: 'nowrap',
              }}
            >
              ЧИСТОТА: {cleanliness}%
            </span>

            {mode === 'timed' ? (
              <span
                className="tabular-nums"
                style={{
                  fontSize: 13.5,
                  fontWeight: 600,
                  letterSpacing: '0.04em',
                  color: 'var(--ink-primary, #18181B)',
                  whiteSpace: 'nowrap',
                }}
              >
                {formatTimer(elapsedMs)}
              </span>
            ) : (
              <span
                aria-label="Режим дзен без таймера"
                style={{
                  fontSize: 15,
                  fontWeight: 600,
                  color: 'var(--ink-muted, #63605A)',
                  lineHeight: 1,
                }}
              >
                ∞
              </span>
            )}
          </div>

          {/* Pill Toggle: НА ВРЕМЯ · ДЗЕН */}
          <div
            role="group"
            aria-label="Режим игры"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              padding: 2,
              borderRadius: 999,
              border: '1px solid var(--ruler-line, #D8D3C8)',
              backgroundColor: 'rgba(216, 211, 200, 0.28)',
              flexShrink: 0,
            }}
          >
            <button
              type="button"
              onClick={() => {
                soundEngine.unlock();
                hapticSelection();
                setMode('timed');
              }}
              aria-pressed={mode === 'timed'}
              style={{
                padding: '4px 9px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.03em',
                lineHeight: 1.15,
                backgroundColor:
                  mode === 'timed' ? '#FFFFFF' : 'transparent',
                color:
                  mode === 'timed'
                    ? 'var(--ink-primary, #18181B)'
                    : 'var(--ink-muted, #63605A)',
                boxShadow:
                  mode === 'timed'
                    ? '0 1px 2px rgba(24, 24, 27, 0.08)'
                    : 'none',
                transition: 'all 180ms ease',
              }}
            >
              НА ВРЕМЯ
            </button>

            <span
              aria-hidden="true"
              style={{
                fontSize: 10,
                color: 'var(--ink-muted, #63605A)',
                opacity: 0.65,
                padding: '0 2px',
              }}
            >
              ·
            </span>

            <button
              type="button"
              onClick={() => {
                soundEngine.unlock();
                hapticSelection();
                setMode('zen');
              }}
              aria-pressed={mode === 'zen'}
              style={{
                padding: '4px 9px',
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: '0.03em',
                lineHeight: 1.15,
                backgroundColor: mode === 'zen' ? '#FFFFFF' : 'transparent',
                color:
                  mode === 'zen'
                    ? 'var(--ink-primary, #18181B)'
                    : 'var(--ink-muted, #63605A)',
                boxShadow:
                  mode === 'zen'
                    ? '0 1px 2px rgba(24, 24, 27, 0.08)'
                    : 'none',
                transition: 'all 180ms ease',
              }}
            >
              ДЗЕН
            </button>
          </div>
        </div>

        {/* Bottom 1px millimeter ruler SVG (ticks ascending) */}
        <svg
          width="100%"
          height="12"
          aria-hidden="true"
          style={{ display: 'block', overflow: 'visible' }}
        >
          <defs>
            <pattern
              id="albedo-ruler-bottom"
              width="50"
              height="12"
              patternUnits="userSpaceOnUse"
            >
              <line x1="0.5" y1="12" x2="0.5" y2="1" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="10.5" y1="12" x2="10.5" y2="7" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="20.5" y1="12" x2="20.5" y2="7" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="25.5" y1="12" x2="25.5" y2="4" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="30.5" y1="12" x2="30.5" y2="7" stroke="#D8D3C8" strokeWidth="1" />
              <line x1="40.5" y1="12" x2="40.5" y2="7" stroke="#D8D3C8" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width="100%" height="12" fill="url(#albedo-ruler-bottom)" />
          <line
            x1="0"
            y1="11.5"
            x2="100%"
            y2="11.5"
            stroke="#D8D3C8"
            strokeWidth="1"
          />
        </svg>
      </header>

      {/* Interactive 3-Layer Canvas Stage + SVG Loupe + 100% Stamp */}
      <div
        ref={stageRef}
        style={{
          position: 'relative',
          flex: 1,
          width: '100%',
          minHeight: 300,
          overflow: 'hidden',
        }}
      >
        <canvas
          ref={canvasRef}
          className="touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUpOrCancel}
          onPointerCancel={handlePointerUpOrCancel}
          style={{
            display: 'block',
            width: '100%',
            height: '100%',
            cursor: isComplete || exiting ? 'default' : 'grab',
            transform: exiting ? 'scale(1.03)' : 'scale(1)',
            transformOrigin: '50% 48%',
            transition: 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1)',
            willChange: 'transform',
          }}
        />

        {/* Phase 2 Onboarding Ghost-Pull Cue (fades out & unmounts permanently after 1st pluck) */}
        {!hintDismissed && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              opacity: showOnboardingCue ? 1 : 0,
              transition: `opacity ${HINT_FADE_MS}ms ease`,
            }}
          >
            <svg
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                overflow: 'visible',
              }}
            >
              {/* Soft citrus outer glow along radial pull trajectory */}
              <path
                ref={hintGlowPathRef}
                fill="none"
                stroke="rgba(255, 107, 0, 0.28)"
                strokeWidth="7"
                strokeLinecap="round"
              />
              {/* Crisp dashed trajectory arrow marching outward */}
              <path
                ref={hintArrowPathRef}
                fill="none"
                stroke="#F25C05"
                strokeWidth="2.4"
                strokeDasharray="6 5"
                strokeLinecap="round"
              />
              {/* Radial outward arrowhead */}
              <path
                ref={hintArrowHeadRef}
                fill="none"
                stroke="#F25C05"
                strokeWidth="2.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              {/* Subtle grab-zone anchor ring & expanding touch ripple at fiber belly/tip */}
              <circle
                ref={hintAnchorRingRef}
                cx="0"
                cy="0"
                r="7"
                fill="rgba(255, 255, 255, 0.35)"
                stroke="rgba(242, 92, 5, 0.65)"
                strokeWidth="1.5"
              />
              <circle
                ref={hintRippleRef}
                cx="0"
                cy="0"
                r="10"
                fill="none"
                stroke="rgba(242, 92, 5, 0.72)"
                strokeWidth="1.8"
                opacity="0"
              />
              {/* Gliding translucent finger ring */}
              <g ref={hintFingerGroupRef} opacity="0">
                <circle
                  cx="0"
                  cy="0"
                  r="19"
                  fill="rgba(255, 255, 255, 0.32)"
                  stroke="rgba(242, 92, 5, 0.36)"
                  strokeWidth="1.4"
                />
                <circle
                  cx="0"
                  cy="0"
                  r="12.5"
                  fill="rgba(255, 255, 255, 0.62)"
                  stroke="#F25C05"
                  strokeWidth="2.2"
                />
                <circle cx="0" cy="0" r="3.5" fill="#F25C05" />
              </g>
            </svg>

            <div
              ref={hintPillRef}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                padding: '6px 12px',
                borderRadius: 999,
                backgroundColor: 'rgba(255, 255, 255, 0.94)',
                backdropFilter: 'blur(6px)',
                WebkitBackdropFilter: 'blur(6px)',
                border: '1px solid rgba(242, 92, 5, 0.32)',
                boxShadow: '0 6px 18px rgba(24, 24, 27, 0.12)',
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: '0.05em',
                color: 'var(--ink-primary, #18181B)',
                whiteSpace: 'nowrap',
                visibility: 'hidden',
                willChange: 'transform',
              }}
            >
              ТЯНИ НИТОЧКУ НАРУЖУ →
            </div>
          </div>
        )}

        {/* 96% Climax: Jeweler's Magnifying Reticle SVG + Pill Badge */}
        {isClimax && (
          <>
            <svg
              aria-hidden="true"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                overflow: 'visible',
                opacity: exiting ? 0 : 1,
                transition: 'opacity 180ms ease',
              }}
            >
              <g ref={loupeGroupRef} style={{ visibility: 'hidden' }}>
                {/* Soft outer jeweler's lens rim */}
                <circle
                  cx="0"
                  cy="0"
                  r="38"
                  fill="rgba(255, 255, 255, 0.06)"
                  stroke="rgba(255, 250, 240, 0.65)"
                  strokeWidth="3.5"
                />
                {/* Crisp dark precision bezel */}
                <circle
                  cx="0"
                  cy="0"
                  r="36"
                  fill="none"
                  stroke="#3F3B36"
                  strokeWidth="1.25"
                />
                {/* Citrus signal tick marks at 45° NE and SE (matching Reference Screen 3) */}
                <line
                  x1="23"
                  y1="-23"
                  x2="33"
                  y2="-33"
                  stroke="#F25C05"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                <line
                  x1="24"
                  y1="24"
                  x2="32"
                  y2="32"
                  stroke="#F25C05"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </g>
            </svg>

            <div
              ref={loupeBadgeRef}
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                pointerEvents: 'none',
                padding: '6px 12px',
                borderRadius: 999,
                backgroundColor: 'rgba(255, 255, 255, 0.94)',
                border: '1px solid var(--ruler-line, #D8D3C8)',
                boxShadow: '0 4px 14px rgba(24, 24, 27, 0.1)',
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: '0.06em',
                color: 'var(--ink-primary, #18181B)',
                whiteSpace: 'nowrap',
                willChange: 'transform, opacity',
                visibility: 'hidden',
                opacity: exiting ? 0 : 1,
                transition: 'opacity 180ms ease',
              }}
            >
              ОСТАЛАСЬ ОДНА!
            </div>
          </>
        )}

        {/* 100% Gloss Finale Stamp */}
        {isComplete && (
          <div
            role="status"
            aria-live="polite"
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'flex-end',
              paddingBottom: 20,
              pointerEvents: 'none',
              opacity: exiting ? 0 : 1,
              transform: exiting
                ? 'translateY(14px) scale(0.96)'
                : 'translateY(0) scale(1)',
              transition:
                'opacity 260ms ease, transform 280ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 4,
                padding: '12px 20px',
                borderRadius: 18,
                backgroundColor: 'rgba(255, 255, 255, 0.94)',
                border: '1.5px solid var(--citrus-primary, #FF6B00)',
                boxShadow: '0 10px 28px rgba(242, 92, 5, 0.18)',
                textAlign: 'center',
              }}
            >
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 800,
                  letterSpacing: '0.08em',
                  color: 'var(--citrus-signal, #F25C05)',
                }}
              >
                100% ГЛЯНЕЦ!
              </span>
              <span
                style={{
                  fontSize: 16,
                  fontWeight: 800,
                  letterSpacing: '0.02em',
                  color: 'var(--ink-primary, #18181B)',
                }}
              >
                ХИРУРГ ПО МАНДАРИНАМ
              </span>
              <span
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: 'var(--leaf-green, #1F6E43)',
                }}
              >
                +1 бонусный билет
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Caption, Progress Bar & Anti-Frustration Valve */}
      <footer
        style={{
          width: '100%',
          flexShrink: 0,
          padding: '6px 20px 18px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 8,
          opacity: exiting ? 0 : entered ? 1 : 0,
          transform: exiting
            ? 'translateY(24px)'
            : entered
              ? 'translateY(0)'
              : 'translateY(16px)',
          transition: exiting
            ? 'transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease'
            : 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1), opacity 340ms cubic-bezier(0.22, 1, 0.36, 1)',
          pointerEvents: exiting ? 'none' : 'auto',
          willChange: 'transform, opacity',
        }}
      >
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            textAlign: 'center',
          }}
        >
          <h2
            style={{
              margin: 0,
              fontSize: 19,
              fontWeight: 800,
              letterSpacing: '-0.015em',
              lineHeight: 1.15,
              color: 'var(--ink-primary, #18181B)',
              textTransform: 'uppercase',
            }}
          >
            {isComplete ? 'ИДЕАЛЬНАЯ ЧИСТОТА!' : 'ЧИСТИМ НИТОЧКИ'}
          </h2>
          <p
            style={{
              margin: 0,
              fontSize: pluckedCount === 0 ? 13.5 : 14.5,
              fontWeight: pluckedCount === 0 ? 700 : 500,
              letterSpacing: pluckedCount === 0 ? '0.02em' : '-0.01em',
              color:
                pluckedCount === 0
                  ? 'var(--citrus-signal, #F25C05)'
                  : 'var(--ink-muted, #63605A)',
              minHeight: 20,
              transition: 'color 220ms ease',
            }}
          >
            {isComplete
              ? 'Все белые ниточки сняты'
              : isClimax
                ? 'Ещё чуть-чуть...'
                : pluckedCount === 0
                  ? 'ПОТЯНИ БЕЛУЮ НИТОЧКУ ОТ ЦЕНТРА →'
                  : 'Снимай белые ниточки пальцем'}
          </p>
        </div>

        {/* Cleanliness Progress Bar */}
        <div
          role="progressbar"
          aria-valuenow={cleanliness}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Чистота мандарина"
          style={{
            width: '100%',
            height: 7,
            borderRadius: 999,
            backgroundColor: 'rgba(216, 211, 200, 0.35)',
            border: '1px solid var(--ruler-line, #D8D3C8)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              width: `${cleanliness}%`,
              height: '100%',
              borderRadius: 999,
              backgroundColor: 'var(--citrus-primary, #FF6B00)',
              transition: 'width 220ms cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          />
        </div>

        {/* Anti-frustration valve: gently appears at >= 70% */}
        <div
          style={{
            minHeight: 24,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            opacity: showSkipValve ? 1 : 0,
            transform: showSkipValve ? 'translateY(0)' : 'translateY(4px)',
            transition: 'opacity 320ms ease, transform 320ms ease',
            pointerEvents: showSkipValve ? 'auto' : 'none',
          }}
        >
          <button
            type="button"
            tabIndex={showSkipValve ? 0 : -1}
            onClick={handleSkipToSlices}
            style={{
              fontSize: 13.5,
              fontWeight: 600,
              color: 'var(--ink-muted, #63605A)',
              padding: '4px 8px',
              textDecoration: 'none',
            }}
          >
            Хватит, делить на дольки →
          </button>
        </div>
      </footer>
    </section>
  );
};

export default PhaseAlbedo;
