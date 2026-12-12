import React, { useEffect, useRef, useState } from 'react';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { OilParticlePool } from '../engine/oilParticles';
import {
  PETAL_0_BASE_ANGLE,
  PETAL_COUNT,
  PETAL_FLICK_PROGRESS,
  PETAL_FLICK_SPEED_PX_S,
  PETAL_PULL_DISTANCE_RATIO,
  PETAL_SNAP_PROGRESS,
  createDetachedPeelChunk,
  createInitialPetals,
  getPetalCreaseCenter,
  pickPetalForDrag,
  renderActivePetalFlaps,
  renderDetachedPeelChunks,
  renderUnpeeledRindLayer,
  stepPetalsSpring,
  updateDetachedPeelChunks,
  type DetachedPeelChunk,
  type PeelPetal,
  type PeelTextures,
  type PetalStageLayout,
} from '../engine/peelPetals';
import {
  ASSET_URLS,
  getCachedImage,
  getSpriteDrawSize,
  getStageMetrics,
  loadImage,
  type StageMetrics,
} from '../engine/sceneLayout';
import type { PhaseIdleAndPeelProps } from '../types/game';

const PEEL_AUDIO_PAUSE_DECAY_MS = 120;
const OIL_MIST_AUDIO_SPEED_PX_S = 380;
const OIL_MIST_AUDIO_COOLDOWN_MS = 520;
const ENTRANCE_DURATION_MS = 420;
const OUTRO_GLIDE_START_MS = 380;
const OUTRO_TOTAL_MS = 750; // 380ms hold + 370ms glide
const STEM_SNAP_DY_THRESHOLD = -38;
const QUICK_TAP_MAX_MS = 220;
const QUICK_TAP_MAX_DIST = 10;
const AUTO_SNAP_DURATION_MS = 260;
const STEM_HINT_DELAY_MS = 0;
const PEEL_DRAG_THRESHOLD_PX = 6;

interface HapticRipple {
  id: number;
  x: number;
  y: number;
  color: string;
}

interface StemPhysicsState {
  mode: 'attached' | 'auto_snap' | 'flying' | 'resting';
  pullDx: number;
  pullDy: number;
  autoSnapElapsed: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  targetX: number;
  targetY: number;
  flightElapsed: number;
  flightDuration: number;
  rotation: number;
  scale: number;
}

interface SquishState {
  active: boolean;
  scaleX: number;
  scaleY: number;
  velX: number;
  velY: number;
  targetX: number;
  targetY: number;
}

interface SvgOverlayState {
  stemHintX: number;
  stemHintY: number;
  petal0RingX: number;
  petal0RingY: number;
  petal0ArrowEndX: number;
  petal0ArrowEndY: number;
  petal0PillX: number;
  petal0PillY: number;
  petal0AngleDeg: number;
  visible: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Draws a warm realistic radial tangerine fallback when WebP assets are still loading.
 */
function drawFallbackWholeFruit(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
): void {
  ctx.save();
  const grad = ctx.createRadialGradient(
    cx - radius * 0.28,
    cy - radius * 0.3,
    radius * 0.08,
    cx,
    cy,
    radius * 1.02,
  );
  grad.addColorStop(0, '#FFA336');
  grad.addColorStop(0.45, '#FF6B00');
  grad.addColorStop(0.84, '#E25300');
  grad.addColorStop(1, '#B83D00');

  ctx.beginPath();
  ctx.ellipse(cx, cy, radius, radius * 0.94, 0, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle citrus dimple pores
  ctx.fillStyle = 'rgba(130, 42, 0, 0.14)';
  for (let i = 0; i < 42; i++) {
    const a = i * 2.39996;
    const rr = radius * 0.82 * Math.sqrt((i + 0.5) / 42);
    const px = cx + Math.cos(a) * rr;
    const py = cy + Math.sin(a) * rr * 0.92;
    ctx.beginPath();
    ctx.arc(px, py, 1.3 + (i % 3) * 0.45, 0, Math.PI * 2);
    ctx.fill();
  }

  // Upper-left studio specular
  const spec = ctx.createRadialGradient(
    cx - radius * 0.34,
    cy - radius * 0.34,
    2,
    cx - radius * 0.34,
    cy - radius * 0.34,
    radius * 0.42,
  );
  spec.addColorStop(0, 'rgba(255, 244, 214, 0.42)');
  spec.addColorStop(1, 'rgba(255, 244, 214, 0)');
  ctx.fillStyle = spec;
  ctx.beginPath();
  ctx.ellipse(cx, cy, radius, radius * 0.94, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws a peeled mandarin with soft white albedo pith veil fallback.
 */
function drawFallbackAlbedoFruit(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
): void {
  ctx.save();
  const r = radius * 0.94;
  const grad = ctx.createRadialGradient(
    cx - r * 0.25,
    cy - r * 0.25,
    r * 0.08,
    cx,
    cy,
    r,
  );
  grad.addColorStop(0, '#FFB552');
  grad.addColorStop(0.55, '#F58524');
  grad.addColorStop(1, '#D26310');

  ctx.beginPath();
  ctx.ellipse(cx, cy, r, r * 0.93, 0, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Segment grooves + delicate white pith strands
  ctx.strokeStyle = 'rgba(245, 239, 228, 0.72)';
  ctx.lineCap = 'round';
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const ex = cx + Math.cos(a) * r * 0.92;
    const ey = cy + Math.sin(a) * r * 0.85;
    const cpx = cx + Math.cos(a + 0.14) * r * 0.5;
    const cpy = cy + Math.sin(a + 0.14) * r * 0.46;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.08);
    ctx.quadraticCurveTo(cpx, cpy, ex, ey);
    ctx.stroke();
  }

  // Soft powdery albedo haze
  const veil = ctx.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
  veil.addColorStop(0, 'rgba(245, 239, 228, 0.34)');
  veil.addColorStop(0.7, 'rgba(245, 239, 228, 0.22)');
  veil.addColorStop(1, 'rgba(245, 239, 228, 0.45)');
  ctx.fillStyle = veil;
  ctx.beginPath();
  ctx.ellipse(cx, cy, r, r * 0.93, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws a crisp procedural stem with two glossy green leaves fallback.
 */
function drawFallbackStem(
  ctx: CanvasRenderingContext2D,
  size: number,
): void {
  ctx.save();
  const s = size * 0.5;

  // Left leaf
  ctx.save();
  ctx.translate(-s * 0.06, -s * 0.14);
  ctx.rotate(-0.48);
  const leftGrad = ctx.createLinearGradient(-s * 0.65, 0, 0, 0);
  leftGrad.addColorStop(0, '#165532');
  leftGrad.addColorStop(0.55, '#1F6E43');
  leftGrad.addColorStop(1, '#2D8A56');
  ctx.fillStyle = leftGrad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-s * 0.26, -s * 0.34, -s * 0.62, -s * 0.18, -s * 0.72, s * 0.14);
  ctx.bezierCurveTo(-s * 0.44, s * 0.28, -s * 0.16, s * 0.18, 0, 0);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.moveTo(-s * 0.04, 0);
  ctx.quadraticCurveTo(-s * 0.35, -s * 0.02, -s * 0.64, s * 0.11);
  ctx.stroke();
  ctx.restore();

  // Right leaf
  ctx.save();
  ctx.translate(s * 0.06, -s * 0.22);
  ctx.rotate(0.32);
  const rightGrad = ctx.createLinearGradient(0, 0, s * 0.58, 0);
  rightGrad.addColorStop(0, '#2B8552');
  rightGrad.addColorStop(0.6, '#1F6E43');
  rightGrad.addColorStop(1, '#144B2C');
  ctx.fillStyle = rightGrad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(s * 0.22, -s * 0.26, s * 0.5, -s * 0.22, s * 0.62, -s * 0.02);
  ctx.bezierCurveTo(s * 0.44, s * 0.18, s * 0.18, s * 0.14, 0, 0);
  ctx.fill();
  ctx.restore();

  // Woody green stem
  ctx.strokeStyle = '#3B5A2A';
  ctx.lineWidth = Math.max(4, s * 0.11);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(0, s * 0.06);
  ctx.quadraticCurveTo(-s * 0.04, -s * 0.24, -s * 0.1, -s * 0.46);
  ctx.stroke();

  // Calyx star base
  ctx.fillStyle = '#2B6E3F';
  ctx.beginPath();
  ctx.ellipse(0, s * 0.06, s * 0.15, s * 0.07, 0, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

export const PhaseIdleAndPeel: React.FC<PhaseIdleAndPeelProps> = ({
  phase,
  onStemSnapped,
  onPeelComplete,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Latest callbacks in refs so RAF & pointer handlers never go stale
  const onStemSnappedRef = useRef(onStemSnapped);
  onStemSnappedRef.current = onStemSnapped;
  const onPeelCompleteRef = useRef(onPeelComplete);
  onPeelCompleteRef.current = onPeelComplete;

  const phaseRef = useRef<'IDLE_STEM' | 'PEELING_SPIRAL'>(phase);
  phaseRef.current = phase;

  // React UI state (kept lean: updates only on integer % or discrete events)
  const [peelPercent, setPeelPercent] = useState(0);
  const [detachedCount, setDetachedCount] = useState(0);
  const [showStemHint, setShowStemHint] = useState(phase === 'IDLE_STEM');
  const [isPeelDragging, setIsPeelDragging] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [isOutroGliding, setIsOutroGliding] = useState(false);
  const [ripples, setRipples] = useState<HapticRipple[]>([]);
  const [svgOverlay, setSvgOverlay] = useState<SvgOverlayState>({
    stemHintX: 0,
    stemHintY: 0,
    petal0RingX: 0,
    petal0RingY: 0,
    petal0ArrowEndX: 0,
    petal0ArrowEndY: 0,
    petal0PillX: 0,
    petal0PillY: 0,
    petal0AngleDeg: -60,
    visible: false,
  });

  // Mutable engine refs (zero React re-renders during 60fps loop)
  const metricsRef = useRef<StageMetrics>(getStageMetrics(360, 520));
  const offscreenPeelRef = useRef<HTMLCanvasElement | null>(null);

  const imagesRef = useRef<{
    wholePeel: HTMLImageElement | null;
    albedoBase: HTMLImageElement | null;
    stemWithLeaves: HTMLImageElement | null;
    peelOuter: HTMLImageElement | null;
    peelInner: HTMLImageElement | null;
  }>({
    wholePeel: getCachedImage(ASSET_URLS.wholePeel) ?? null,
    albedoBase: getCachedImage(ASSET_URLS.albedoBase) ?? null,
    stemWithLeaves: getCachedImage(ASSET_URLS.stemWithLeaves) ?? null,
    peelOuter: getCachedImage(ASSET_URLS.peelOuter) ?? null,
    peelInner: getCachedImage(ASSET_URLS.peelInner) ?? null,
  });

  const texturesRef = useRef<PeelTextures>({
    outerImg: null,
    innerImg: null,
    outerPattern: null,
    innerPattern: null,
  });

  const squishRef = useRef<SquishState>({
    active: false,
    scaleX: 1,
    scaleY: 1,
    velX: 0,
    velY: 0,
    targetX: 1,
    targetY: 1,
  });

  const stemRef = useRef<StemPhysicsState>({
    mode: phase === 'PEELING_SPIRAL' ? 'resting' : 'attached',
    pullDx: 0,
    pullDy: 0,
    autoSnapElapsed: 0,
    x: 0,
    y: 0,
    startX: 0,
    startY: 0,
    targetX: 0,
    targetY: 0,
    flightElapsed: 0,
    flightDuration: 0.46,
    rotation: phase === 'PEELING_SPIRAL' ? -0.45 : 0,
    scale: phase === 'PEELING_SPIRAL' ? 0.62 : 1,
  });

  // 6-Petal analytical peel state refs
  const petalsRef = useRef<PeelPetal[]>(createInitialPetals());
  const activePetalIdRef = useRef<number | null>(null);
  const detachedChunksRef = useRef<DetachedPeelChunk[]>([]);
  const detachedCountRef = useRef(0);
  const abortCountRef = useRef(0);
  const peelStartMsRef = useRef<number>(0);
  const peelCompletedRef = useRef(false);
  const lastForwardProgressMsRef = useRef(0);
  const lastOilAudioMsRef = useRef(-1000);
  const completeTimeoutRef = useRef<number | null>(null);

  // Tactile fruit micro-recoil while gripping/peeling
  const recoilRef = useRef({
    x: 0,
    y: 0,
    rot: 0,
    scaleX: 1,
    scaleY: 1,
  });

  // Choreographed entrance (420ms) & Phase 1 -> Phase 2 outro (380ms hold + 370ms glide = 750ms)
  const entranceActiveRef = useRef(phase === 'IDLE_STEM');
  const entranceElapsedMsRef = useRef(0);
  const outroActiveRef = useRef(false);
  const outroElapsedMsRef = useRef(0);
  const outroGlideTriggeredRef = useRef(false);

  const oilPoolRef = useRef<OilParticlePool>(new OilParticlePool());

  // Pointer interaction state
  const pointerRef = useRef<{
    id: number | null;
    mode: 'none' | 'squish' | 'stem' | 'peel';
    downX: number;
    downY: number;
    lastX: number;
    lastY: number;
    downMs: number;
    lastMoveMs: number;
    maxMoveDist: number;
    smoothedSpeed: number;
    smoothedOutwardSpeed: number;
    dragActivated: boolean;
  }>({
    id: null,
    mode: 'none',
    downX: 0,
    downY: 0,
    lastX: 0,
    lastY: 0,
    downMs: 0,
    lastMoveMs: 0,
    maxMoveDist: 0,
    smoothedSpeed: 0,
    smoothedOutwardSpeed: 0,
    dragActivated: false,
  });

  const idleNoStemPullMsRef = useRef(0);
  const stemHintShownRef = useRef(phase === 'IDLE_STEM');
  const rippleCounterRef = useRef(0);

  const spawnRipple = (x: number, y: number, color = '#FF6B00') => {
    const id = ++rippleCounterRef.current;
    setRipples((prev) => [...prev.slice(-4), { id, x, y, color }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 520);
  };

  /**
   * Computes crown position (dead-center on the actual green calyx star of mandarin_whole_peel.webp)
   * and desk resting position for the detached stem.
   */
  const getStemAnchors = (m: StageMetrics) => {
    const crownX = m.fruitCenterX - m.fruitDiameter * 0.01;
    const crownY = m.fruitCenterY - m.fruitDiameter * 0.094;
    const deskX = Math.max(40, m.fruitCenterX - m.fruitDiameter * 0.54);
    const deskY = Math.min(m.height - 34, m.fruitCenterY + m.fruitDiameter * 0.5);
    return { crownX, crownY, deskX, deskY };
  };

  const getStageLayout = (m: StageMetrics): PetalStageLayout => ({
    fruitCenterX: m.fruitCenterX,
    fruitCenterY: m.fruitCenterY,
    fruitRadius: m.fruitDiameter * 0.5,
    stageWidth: m.width,
    stageHeight: m.height,
  });

  /**
   * Refreshes the SVG overlay coordinates (Phase 0 stem cue & Phase 1 Petal #0 onboarding).
   */
  const syncSvgOverlay = (m: StageMetrics) => {
    const r = m.fruitDiameter * 0.5;
    const { crownX, crownY } = getStemAnchors(m);

    const dirX = Math.cos(PETAL_0_BASE_ANGLE);
    const dirY = Math.sin(PETAL_0_BASE_ANGLE);

    const petal0RingX = m.fruitCenterX + dirX * (r * 0.28);
    const petal0RingY = m.fruitCenterY + dirY * (r * 0.28) * 0.95;
    const petal0ArrowEndX = m.fruitCenterX + dirX * (r * 1.14);
    const petal0ArrowEndY = m.fruitCenterY + dirY * (r * 1.14) * 0.95;

    // Keep floating pill comfortably inside the stage width (pill width ~196px)
    const petal0PillX = clamp(petal0ArrowEndX - 10, 108, Math.max(108, m.width - 108));
    const petal0PillY = Math.max(24, petal0ArrowEndY - 24);

    setSvgOverlay({
      stemHintX: crownX + m.fruitDiameter * 0.05,
      stemHintY: Math.max(36, crownY - m.fruitDiameter * 0.48),
      petal0RingX,
      petal0RingY,
      petal0ArrowEndX,
      petal0ArrowEndY,
      petal0PillX,
      petal0PillY,
      petal0AngleDeg: (PETAL_0_BASE_ANGLE * 180) / Math.PI,
      visible: m.width > 10 && m.height > 10,
    });
  };

  // Load images asynchronously without caching broken loads
  useEffect(() => {
    let cancelled = false;

    const loadAsset = (
      url: string,
      key: keyof typeof imagesRef.current,
    ) => {
      loadImage(url)
        .then((img) => {
          if (cancelled) return;
          imagesRef.current[key] = img;

          const canvas = canvasRef.current;
          const ctx = canvas?.getContext('2d');
          if (ctx) {
            if (key === 'peelOuter') {
              texturesRef.current.outerImg = img;
              texturesRef.current.outerPattern = ctx.createPattern(img, 'repeat');
            } else if (key === 'peelInner') {
              texturesRef.current.innerImg = img;
              texturesRef.current.innerPattern = ctx.createPattern(img, 'repeat');
            }
          }
        })
        .catch(() => {
          // Graceful warm fallback remains active
        });
    };

    loadAsset(ASSET_URLS.wholePeel, 'wholePeel');
    loadAsset(ASSET_URLS.albedoBase, 'albedoBase');
    loadAsset(ASSET_URLS.stemWithLeaves, 'stemWithLeaves');
    loadAsset(ASSET_URLS.peelOuter, 'peelOuter');
    loadAsset(ASSET_URLS.peelInner, 'peelInner');

    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Snaps a petal cleanly off the tangerine, launches its curved 3D shell onto the
   * perimeter tablecloth, and triggers the 380ms hold + 370ms outro once all 6 detach.
   */
  const snapPetalOff = (
    petal: PeelPetal,
    launchVx: number,
    launchVy: number,
    now: number,
  ) => {
    if (petal.status === 'detached') return;
    const m = metricsRef.current;
    const r = m.fruitDiameter * 0.5;

    petal.status = 'detached';
    petal.pullProgress = 1;
    petal.targetProgress = 1;
    petal.pullVel = 0;
    petal.lateralBend = 0;
    petal.targetLateralBend = 0;

    if (activePetalIdRef.current === petal.id) {
      activePetalIdRef.current = null;
    }

    // Release active drag so player can cleanly grab the next petal
    pointerRef.current.mode = 'none';
    pointerRef.current.dragActivated = false;
    setIsPeelDragging(false);
    setOnboardingDismissed(true);

    soundEngine.stopPeelLoop();
    soundEngine.playPeelBreak();
    maxBridge.hapticImpact('medium');

    // Launch curved rigid-elastic 3D shell onto its clean perimeter tablecloth slot
    const slotIdx = detachedCountRef.current;
    const chunk = createDetachedPeelChunk(
      petal,
      getStageLayout(m),
      launchVx,
      launchVy,
      slotIdx,
    );
    detachedChunksRef.current.push(chunk);

    // Subtle relieved citrus recoil on snap-off
    squishRef.current.active = false;
    squishRef.current.velX += 1.6;
    squishRef.current.velY -= 1.3;

    const snapX = m.fruitCenterX + petal.dirX * r * 0.85;
    const snapY = m.fruitCenterY + petal.dirY * r * 0.8;
    spawnRipple(snapX, snapY, '#FF6B00');

    detachedCountRef.current += 1;
    const nextDetached = detachedCountRef.current;
    setDetachedCount(nextDetached);

    // Check completion: all 6 petals peeled!
    if (nextDetached >= PETAL_COUNT && !peelCompletedRef.current) {
      peelCompletedRef.current = true;
      setPeelPercent(100);
      maxBridge.hapticNotification('success');

      squishRef.current.velX += 1.2;
      squishRef.current.velY -= 1.0;

      // Begin choreographed outro: 380ms hold while 6th shell bounces, 370ms glide off-screen
      outroActiveRef.current = true;
      outroElapsedMsRef.current = 0;
      outroGlideTriggeredRef.current = false;
      setIsOutroGliding(false);

      const durationMs = Math.max(
        400,
        Math.round(performance.now() - (peelStartMsRef.current || now)),
      );
      const isIdeal = abortCountRef.current <= 1;

      if (completeTimeoutRef.current !== null) {
        window.clearTimeout(completeTimeoutRef.current);
      }
      completeTimeoutRef.current = window.setTimeout(() => {
        onPeelCompleteRef.current({
          idealSpiral: isIdeal,
          durationMs,
        });
      }, OUTRO_TOTAL_MS);
    }
  };

  // Reset / sync internal state when `phase` prop transitions
  useEffect(() => {
    const m = metricsRef.current;
    const { crownX, crownY, deskX, deskY } = getStemAnchors(m);

    if (completeTimeoutRef.current !== null) {
      window.clearTimeout(completeTimeoutRef.current);
      completeTimeoutRef.current = null;
    }

    if (phase === 'IDLE_STEM') {
      petalsRef.current = createInitialPetals();
      activePetalIdRef.current = null;
      detachedChunksRef.current = [];
      detachedCountRef.current = 0;
      abortCountRef.current = 0;
      peelCompletedRef.current = false;
      lastForwardProgressMsRef.current = 0;
      idleNoStemPullMsRef.current = 0;
      stemHintShownRef.current = true;
      outroActiveRef.current = false;
      outroElapsedMsRef.current = 0;
      outroGlideTriggeredRef.current = false;
      entranceActiveRef.current = true;
      entranceElapsedMsRef.current = 0;
      recoilRef.current = { x: 0, y: 0, rot: 0, scaleX: 1, scaleY: 1 };

      setShowStemHint(true);
      setPeelPercent(0);
      setDetachedCount(0);
      setIsPeelDragging(false);
      setOnboardingDismissed(false);
      setIsOutroGliding(false);

      oilPoolRef.current.reset();
      soundEngine.stopPeelLoop();

      stemRef.current = {
        mode: 'attached',
        pullDx: 0,
        pullDy: 0,
        autoSnapElapsed: 0,
        x: crownX,
        y: crownY,
        startX: crownX,
        startY: crownY,
        targetX: deskX,
        targetY: deskY,
        flightElapsed: 0,
        flightDuration: 0.46,
        rotation: 0,
        scale: 1,
      };

      syncSvgOverlay(m);
    } else if (phase === 'PEELING_SPIRAL') {
      peelStartMsRef.current = performance.now();
      petalsRef.current = createInitialPetals();
      activePetalIdRef.current = null;
      detachedChunksRef.current = [];
      detachedCountRef.current = 0;
      abortCountRef.current = 0;
      peelCompletedRef.current = false;
      lastForwardProgressMsRef.current = performance.now();
      outroActiveRef.current = false;
      outroElapsedMsRef.current = 0;
      outroGlideTriggeredRef.current = false;
      entranceActiveRef.current = false;
      recoilRef.current = { x: 0, y: 0, rot: 0, scaleX: 1, scaleY: 1 };

      setPeelPercent(0);
      setDetachedCount(0);
      setShowStemHint(false);
      setIsPeelDragging(false);
      setOnboardingDismissed(false);
      setIsOutroGliding(false);

      // If entered directly in PEELING_SPIRAL (e.g. "Peel another"), place stem resting at bottom-left
      if (stemRef.current.mode === 'attached' || stemRef.current.mode === 'auto_snap') {
        stemRef.current = {
          mode: 'resting',
          pullDx: 0,
          pullDy: 0,
          autoSnapElapsed: 0,
          x: deskX,
          y: deskY,
          startX: deskX,
          startY: deskY,
          targetX: deskX,
          targetY: deskY,
          flightElapsed: 0.46,
          flightDuration: 0.46,
          rotation: -0.45,
          scale: 0.62,
        };
      }

      syncSvgOverlay(m);
    }
  }, [phase]);

  // Trigger stem snap transition (used by drag dy < -38px or 260ms auto-snap tap)
  const triggerStemSnap = () => {
    const stem = stemRef.current;
    if (stem.mode === 'flying' || stem.mode === 'resting') return;

    const m = metricsRef.current;
    const { crownX, crownY, deskX, deskY } = getStemAnchors(m);

    maxBridge.hapticImpact('medium');
    soundEngine.playStemSnap();
    spawnRipple(crownX, crownY, '#1F6E43');
    setShowStemHint(false);

    stem.mode = 'flying';
    stem.startX = crownX + stem.pullDx * 0.35;
    stem.startY = crownY + Math.min(0, stem.pullDy * 0.5);
    stem.x = stem.startX;
    stem.y = stem.startY;
    stem.targetX = deskX;
    stem.targetY = deskY;
    stem.flightElapsed = 0;
    stem.flightDuration = 0.48;
    stem.pullDx = 0;
    stem.pullDy = 0;

    // Gentle fruit recoil bounce on snap
    squishRef.current.velY += 1.4;
    squishRef.current.velX -= 1.1;

    onStemSnappedRef.current();
  };

  // Main ResizeObserver + 60fps Canvas RAF loop
  useEffect(() => {
    const stageEl = stageRef.current;
    const canvas = canvasRef.current;
    if (!stageEl || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!offscreenPeelRef.current) {
      offscreenPeelRef.current = document.createElement('canvas');
    }

    // Build patterns if textures were already cached before mount
    if (imagesRef.current.peelOuter && !texturesRef.current.outerPattern) {
      texturesRef.current.outerImg = imagesRef.current.peelOuter;
      texturesRef.current.outerPattern = ctx.createPattern(imagesRef.current.peelOuter, 'repeat');
    }
    if (imagesRef.current.peelInner && !texturesRef.current.innerPattern) {
      texturesRef.current.innerImg = imagesRef.current.peelInner;
      texturesRef.current.innerPattern = ctx.createPattern(imagesRef.current.peelInner, 'repeat');
    }

    const updateCanvasSize = () => {
      const rect = stageEl.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      const m = getStageMetrics(w, h);
      metricsRef.current = m;

      canvas.width = Math.round(m.width * m.dpr);
      canvas.height = Math.round(m.height * m.dpr);
      canvas.style.width = `${m.width}px`;
      canvas.style.height = `${m.height}px`;

      const { deskX, deskY, crownX, crownY } = getStemAnchors(m);
      if (stemRef.current.mode === 'resting') {
        stemRef.current.x = deskX;
        stemRef.current.y = deskY;
        stemRef.current.targetX = deskX;
        stemRef.current.targetY = deskY;
      } else if (stemRef.current.mode === 'attached') {
        stemRef.current.x = crownX;
        stemRef.current.y = crownY;
      }

      syncSvgOverlay(m);
    };

    updateCanvasSize();
    const ro = new ResizeObserver(updateCanvasSize);
    ro.observe(stageEl);

    let rafId = 0;
    let lastTime = performance.now();

    const drawStemAt = (
      c: CanvasRenderingContext2D,
      x: number,
      y: number,
      size: number,
      rotation: number,
      scaleY: number,
      withDeskShadow: boolean,
    ) => {
      c.save();
      c.translate(x, y);

      if (withDeskShadow) {
        c.save();
        c.fillStyle = 'rgba(24, 24, 27, 0.14)';
        c.beginPath();
        c.ellipse(2, size * 0.14, size * 0.34, size * 0.1, 0, 0, Math.PI * 2);
        c.fill();
        c.restore();
      }

      c.rotate(rotation);
      c.scale(1, scaleY);

      const stemImg = imagesRef.current.stemWithLeaves;
      if (stemImg && stemImg.complete && stemImg.naturalWidth > 0) {
        // Anchor woody twig junction (norm 0.34, 0.82) straight into the green calyx star
        c.drawImage(stemImg, -size * 0.34, -size * 0.82, size, size);
      } else {
        drawFallbackStem(c, size);
      }

      c.restore();
    };

    const frame = (now: number) => {
      const dtMs = Math.min(33, Math.max(1, now - lastTime));
      const dtSec = dtMs / 1000;
      lastTime = now;

      const m = metricsRef.current;
      const r = m.fruitDiameter * 0.5;
      const drawSize = getSpriteDrawSize(m.fruitDiameter);

      // 1. Update squish damped spring
      const sq = squishRef.current;
      if (sq.active) {
        const lerp = 1 - Math.exp(-22 * dtSec);
        sq.scaleX += (sq.targetX - sq.scaleX) * lerp;
        sq.scaleY += (sq.targetY - sq.scaleY) * lerp;
        sq.velX = 0;
        sq.velY = 0;
      } else {
        const stiffness = 260;
        const damping = 14;
        const ax = (1 - sq.scaleX) * stiffness - sq.velX * damping;
        const ay = (1 - sq.scaleY) * stiffness - sq.velY * damping;
        sq.velX += ax * dtSec;
        sq.velY += ay * dtSec;
        sq.scaleX += sq.velX * dtSec;
        sq.scaleY += sq.velY * dtSec;
      }

      // 2. Update Phase 0 stem physics
      const stem = stemRef.current;
      if (phaseRef.current === 'IDLE_STEM' && stem.mode === 'attached') {
        if (pointerRef.current.mode !== 'stem') {
          idleNoStemPullMsRef.current += dtMs;
          if (idleNoStemPullMsRef.current >= STEM_HINT_DELAY_MS && !stemHintShownRef.current) {
            stemHintShownRef.current = true;
            setShowStemHint(true);
          }
          const back = Math.exp(-16 * dtSec);
          stem.pullDx *= back;
          stem.pullDy *= back;
        }
      } else if (stem.mode === 'auto_snap') {
        stem.autoSnapElapsed += dtMs;
        const p = clamp(stem.autoSnapElapsed / AUTO_SNAP_DURATION_MS, 0, 1);
        stem.pullDy = -40 * (p * p);
        stem.pullDx = Math.sin(p * Math.PI) * 5;
        if (p >= 1) {
          triggerStemSnap();
        }
      } else if (stem.mode === 'flying') {
        stem.flightElapsed += dtSec;
        const u = clamp(stem.flightElapsed / stem.flightDuration, 0, 1);
        const easeX = 1 - Math.pow(1 - u, 2);
        stem.x = stem.startX + (stem.targetX - stem.startX) * easeX;
        const linearY = stem.startY + (stem.targetY - stem.startY) * u;
        const arcHeight = Math.max(70, m.fruitDiameter * 0.42);
        stem.y = linearY - Math.sin(u * Math.PI) * arcHeight;
        stem.scale = 1 - (1 - 0.62) * u;
        stem.rotation = -0.45 * u - Math.sin(u * Math.PI) * 0.35;

        if (u >= 1) {
          stem.mode = 'resting';
          stem.x = stem.targetX;
          stem.y = stem.targetY;
          stem.scale = 0.62;
          stem.rotation = -0.45;
        }
      }

      // 3. Choreographed mount entrance (420ms)
      let entranceX = 0;
      let entranceY = 0;
      let entranceRot = 0;
      if (entranceActiveRef.current) {
        entranceElapsedMsRef.current += dtMs;
        const u = clamp(entranceElapsedMsRef.current / ENTRANCE_DURATION_MS, 0, 1);
        if (u >= 1) {
          entranceActiveRef.current = false;
        } else {
          const spring = 1 - Math.exp(-8.5 * u) * Math.cos(u * Math.PI * 1.35);
          const rem = 1 - spring;
          entranceX = -64 * rem;
          entranceY = -8 * Math.sin(u * Math.PI) * (1 - u);
          entranceRot = -0.22 * rem;
        }
      }

      // 4. Choreographed outro (380ms hold + 370ms glide = 750ms)
      let outroGlideT = 0;
      if (outroActiveRef.current) {
        outroElapsedMsRef.current += dtMs;
        if (outroElapsedMsRef.current >= OUTRO_GLIDE_START_MS && !outroGlideTriggeredRef.current) {
          outroGlideTriggeredRef.current = true;
          setIsOutroGliding(true);
        }
        outroGlideT = clamp(
          (outroElapsedMsRef.current - OUTRO_GLIDE_START_MS) /
            (OUTRO_TOTAL_MS - OUTRO_GLIDE_START_MS),
          0,
          1,
        );
      }

      // 5. Critically damped spring update for all 6 petals (zeta = 1.0, zero overshoot)
      const petals = petalsRef.current;
      const activeId = activePetalIdRef.current;
      if (phaseRef.current === 'PEELING_SPIRAL') {
        stepPetalsSpring(petals, activeId, dtSec);

        // Compute continuous progress across all 6 petals + check haptics/snap threshold
        let progressSum = 0;
        for (let i = 0; i < petals.length; i++) {
          const p = petals[i];
          if (p.status === 'detached') {
            progressSum += 1;
          } else {
            progressSum += clamp(p.pullProgress / PETAL_SNAP_PROGRESS, 0, 0.99);
            if (p.id === activeId && p.status === 'pulling') {
              if (p.pullProgress >= 0.25 && !p.haptic25Fired) {
                p.haptic25Fired = true;
                maxBridge.hapticSelection();
              }
              if (p.pullProgress >= 0.5 && !p.haptic50Fired) {
                p.haptic50Fired = true;
                maxBridge.hapticSelection();
              }
              if (p.pullProgress >= PETAL_SNAP_PROGRESS && !peelCompletedRef.current) {
                snapPetalOff(
                  p,
                  p.dirX * Math.max(180, pointerRef.current.smoothedOutwardSpeed * 0.5),
                  p.dirY * Math.max(180, pointerRef.current.smoothedOutwardSpeed * 0.5),
                  now,
                );
              }
            }
          }
        }

        const pct = peelCompletedRef.current
          ? 100
          : Math.min(99, Math.round((progressSum / PETAL_COUNT) * 100));
        setPeelPercent((prev) => (prev !== pct ? pct : prev));
      }

      // 6. Tactile fruit micro-recoil while pulling a petal
      const activePetal =
        activeId !== null ? petals.find((p) => p.id === activeId && p.status === 'pulling') : null;
      const draggingPeel =
        phaseRef.current === 'PEELING_SPIRAL' &&
        Boolean(activePetal) &&
        !peelCompletedRef.current;

      const rec = recoilRef.current;
      let targetRecX = 0;
      let targetRecY = 0;
      let targetRecRot = 0;
      let targetRecSx = 1;
      let targetRecSy = 1;
      if (draggingPeel && activePetal) {
        const pullMag = clamp(activePetal.pullProgress, 0, 1);
        targetRecX = clamp(activePetal.dirX * (1.2 + pullMag * 2.0), -3, 3);
        targetRecY = clamp(activePetal.dirY * (1.2 + pullMag * 2.0), -3, 3);
        targetRecRot = clamp(activePetal.lateralBend * 0.04, -0.025, 0.025);
        targetRecSx = 1 + 0.012 * pullMag;
        targetRecSy = 1 - 0.01 * pullMag;

        // Smoothly decay peel loop audio ONLY when forward progress pauses > 120ms
        if (now - lastForwardProgressMsRef.current > PEEL_AUDIO_PAUSE_DECAY_MS) {
          pointerRef.current.smoothedSpeed *= Math.exp(-10 * dtSec);
          soundEngine.updatePeelLoop(pointerRef.current.smoothedSpeed);
        }
      }
      const recLerp = 1 - Math.exp((outroActiveRef.current ? -24 : -16) * dtSec);
      rec.x += (targetRecX - rec.x) * recLerp;
      rec.y += (targetRecY - rec.y) * recLerp;
      rec.rot += (targetRecRot - rec.rot) * recLerp;
      rec.scaleX += (targetRecSx - rec.scaleX) * recLerp;
      rec.scaleY += (targetRecSy - rec.scaleY) * recLerp;

      if (detachedChunksRef.current.length > 0) {
        updateDetachedPeelChunks(detachedChunksRef.current, getStageLayout(m), dtSec);
      }

      oilPoolRef.current.update(dtSec);

      // ==================== RENDER (4-Layer Analytical 2D Canvas) ====================
      ctx.save();
      ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
      ctx.clearRect(0, 0, m.width, m.height);

      const fruitOffsetX = entranceX + rec.x;
      const fruitOffsetY = entranceY + rec.y;
      const totalScaleX = sq.scaleX * rec.scaleX;
      const totalScaleY = sq.scaleY * rec.scaleY;

      // ---------- LAYER 0: Fruit shadow + resting green stem + fallen 3D curved peel shells ----------
      const shadowY = m.fruitCenterY + r * 0.88 + fruitOffsetY * 0.35;
      const shadowX = m.fruitCenterX + r * 0.06 + fruitOffsetX;
      const shadowGrad = ctx.createRadialGradient(
        shadowX,
        shadowY,
        r * 0.08,
        shadowX,
        shadowY,
        r * 0.92,
      );
      shadowGrad.addColorStop(0, 'rgba(24, 24, 27, 0.22)');
      shadowGrad.addColorStop(0.55, 'rgba(24, 24, 27, 0.09)');
      shadowGrad.addColorStop(1, 'rgba(24, 24, 27, 0)');
      ctx.save();
      ctx.translate(shadowX, shadowY);
      ctx.scale(1.06 * totalScaleX, 0.26);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
      ctx.fillStyle = shadowGrad;
      ctx.fill();
      ctx.restore();

      // Resting detached green stem on bottom-left tablecloth (glides off during outro)
      if (stem.mode === 'resting') {
        const easedOutro = outroGlideT * outroGlideT * (3 - 2 * outroGlideT);
        const stemAlpha = 1 - easedOutro;
        if (stemAlpha > 0.01) {
          ctx.save();
          ctx.globalAlpha = stemAlpha;
          drawStemAt(
            ctx,
            stem.x - easedOutro * 130,
            stem.y + easedOutro * 26,
            m.fruitDiameter * 0.52 * stem.scale,
            stem.rotation - easedOutro * 0.25,
            1,
            true,
          );
          ctx.restore();
        }
      }

      // Fallen rigid-elastic curved 3D peel shells on perimeter tablecloth
      if (detachedChunksRef.current.length > 0) {
        renderDetachedPeelChunks(ctx, detachedChunksRef.current, texturesRef.current, outroGlideT);
      }

      // ---------- LAYER 1 & LAYER 2 (inside fruit recoil/squish/entrance transform) ----------
      ctx.save();
      ctx.translate(m.fruitCenterX + fruitOffsetX, m.fruitCenterY + fruitOffsetY);
      ctx.rotate(entranceRot + rec.rot);
      ctx.scale(totalScaleX, totalScaleY);
      ctx.translate(-m.fruitCenterX, -m.fruitCenterY);

      // LAYER 1a: Bare tangerine segments underneath (`mandarin_albedo_base.webp`)
      const albedoImg = imagesRef.current.albedoBase;
      if (albedoImg && albedoImg.complete && albedoImg.naturalWidth > 0) {
        ctx.drawImage(
          albedoImg,
          m.fruitCenterX - drawSize * 0.5,
          m.fruitCenterY - drawSize * 0.5,
          drawSize,
          drawSize,
        );
      } else {
        drawFallbackAlbedoFruit(ctx, m.fruitCenterX, m.fruitCenterY, r);
      }

      // LAYER 1b: Remaining unpeeled rind (`mandarin_whole_peel.webp`) clipped to unpeeled wedges
      // with 4.5px creamy #F5EFE4 pith cut rim & warm cut-depth shadow along exposed tear seams
      if (!peelCompletedRef.current && offscreenPeelRef.current) {
        renderUnpeeledRindLayer(
          ctx,
          offscreenPeelRef.current,
          petals,
          imagesRef.current.wholePeel,
          drawFallbackWholeFruit,
          m.fruitCenterX,
          m.fruitCenterY,
          r,
          drawSize,
          m.dpr,
          m.width,
          m.height,
        );
      }

      // LAYER 2: Analytical curved 3D folded peel-back flap (ONLY when pullProgress > 0.01)
      if (phaseRef.current === 'PEELING_SPIRAL' && !peelCompletedRef.current) {
        renderActivePetalFlaps(
          ctx,
          petals,
          texturesRef.current,
          m.fruitCenterX,
          m.fruitCenterY,
          r,
        );
      }

      ctx.restore();

      // Attached, auto-snapping, or flying stem (Phase 0 -> Phase 1 handoff)
      if (stem.mode === 'attached' || stem.mode === 'auto_snap') {
        const { crownX, crownY } = getStemAnchors(m);
        const stretchT = clamp(-stem.pullDy / 42, 0, 1);
        const stemScaleY = 1 + stretchT * 0.14;
        const stemTilt = clamp(stem.pullDx / 90, -0.32, 0.32) + entranceRot;
        const crownOffsetX = crownX - m.fruitCenterX;
        const crownOffsetY = crownY - m.fruitCenterY;
        const cosE = Math.cos(entranceRot);
        const sinE = Math.sin(entranceRot);
        const rotCrownX =
          m.fruitCenterX + (crownOffsetX * cosE - crownOffsetY * sinE) * totalScaleX;
        const rotCrownY =
          m.fruitCenterY + (crownOffsetX * sinE + crownOffsetY * cosE) * totalScaleY;
        const drawX = rotCrownX + fruitOffsetX + stem.pullDx * 0.18;
        const drawY = rotCrownY + fruitOffsetY + Math.min(4, stem.pullDy * 0.25);

        drawStemAt(ctx, drawX, drawY, m.fruitDiameter * 0.5, stemTilt, stemScaleY, false);
      } else if (stem.mode === 'flying') {
        drawStemAt(
          ctx,
          stem.x,
          stem.y,
          m.fruitDiameter * 0.5 * stem.scale,
          stem.rotation,
          1,
          false,
        );
      }

      // ---------- LAYER 3: Citrus essential oil spray & refractive glass droplets ----------
      oilPoolRef.current.render(ctx);

      ctx.restore();

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
      soundEngine.stopPeelLoop();
      if (completeTimeoutRef.current !== null) {
        window.clearTimeout(completeTimeoutRef.current);
        completeTimeoutRef.current = null;
      }
      if (offscreenPeelRef.current) {
        offscreenPeelRef.current.width = 0;
        offscreenPeelRef.current.height = 0;
        offscreenPeelRef.current = null;
      }
    };
  }, []);

  // ==================== POINTER HANDLERS ====================

  const getStagePoint = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // CRITICAL: Synchronous audio unlock inside first pointerdown for iOS/MAX WebView
    soundEngine.unlock();

    if (pointerRef.current.id !== null) return;

    const pt = getStagePoint(e);
    const m = metricsRef.current;
    const now = performance.now();

    if (phaseRef.current === 'IDLE_STEM') {
      const stem = stemRef.current;
      if (stem.mode !== 'attached') return;

      const { crownX, crownY } = getStemAnchors(m);
      const hitHalfW = Math.max(54, m.fruitDiameter * 0.24);
      const hitHalfH = Math.max(54, m.fruitDiameter * 0.24);
      const hitCenterX = crownX + m.fruitDiameter * 0.04;
      const hitCenterY = crownY - m.fruitDiameter * 0.14;

      const inStemHitbox =
        Math.abs(pt.x - hitCenterX) <= hitHalfW &&
        Math.abs(pt.y - hitCenterY) <= hitHalfH;

      if (inStemHitbox) {
        e.currentTarget.setPointerCapture(e.pointerId);
        pointerRef.current = {
          id: e.pointerId,
          mode: 'stem',
          downX: pt.x,
          downY: pt.y,
          lastX: pt.x,
          lastY: pt.y,
          downMs: now,
          lastMoveMs: now,
          maxMoveDist: 0,
          smoothedSpeed: 0,
          smoothedOutwardSpeed: 0,
          dragActivated: false,
        };
        maxBridge.hapticImpact('light');
        return;
      }

      // Check fruit body squish
      const distToFruit = Math.hypot(pt.x - m.fruitCenterX, pt.y - m.fruitCenterY);
      if (distToFruit <= m.fruitDiameter * 0.56) {
        e.currentTarget.setPointerCapture(e.pointerId);
        const pressure = clamp(e.pressure > 0 ? e.pressure : 0.85, 0.55, 1.2);
        squishRef.current.active = true;
        squishRef.current.targetX = 1 + 0.08 * pressure;
        squishRef.current.targetY = 1 - 0.07 * pressure;

        maxBridge.hapticImpact('light');
        soundEngine.playSquish();
        spawnRipple(pt.x, pt.y, '#FF6B00');

        pointerRef.current = {
          id: e.pointerId,
          mode: 'squish',
          downX: pt.x,
          downY: pt.y,
          lastX: pt.x,
          lastY: pt.y,
          downMs: now,
          lastMoveMs: now,
          maxMoveDist: 0,
          smoothedSpeed: 0,
          smoothedOutwardSpeed: 0,
          dragActivated: false,
        };
      }
      return;
    }

    // Phase 1: PEELING_SPIRAL — forgiving touch capture anywhere on/around the fruit
    if (phaseRef.current === 'PEELING_SPIRAL' && !peelCompletedRef.current) {
      const r = m.fruitDiameter * 0.5;
      const distToFruit = Math.hypot(pt.x - m.fruitCenterX, pt.y - m.fruitCenterY);

      if (distToFruit <= r * 1.34) {
        e.currentTarget.setPointerCapture(e.pointerId);
        pointerRef.current = {
          id: e.pointerId,
          mode: 'peel',
          downX: pt.x,
          downY: pt.y,
          lastX: pt.x,
          lastY: pt.y,
          downMs: now,
          lastMoveMs: now,
          maxMoveDist: 0,
          smoothedSpeed: 0,
          smoothedOutwardSpeed: 0,
          dragActivated: false,
        };
        lastForwardProgressMsRef.current = now;
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pointerRef.current;
    if (p.id !== e.pointerId) return;

    const pt = getStagePoint(e);
    const now = performance.now();
    const dtSec = Math.max(0.004, (now - p.lastMoveMs) / 1000);
    const prevX = p.lastX;
    const prevY = p.lastY;
    const dx = pt.x - prevX;
    const dy = pt.y - prevY;
    const stepDist = Math.hypot(dx, dy);

    p.lastX = pt.x;
    p.lastY = pt.y;
    p.lastMoveMs = now;
    p.maxMoveDist = Math.max(p.maxMoveDist, Math.hypot(pt.x - p.downX, pt.y - p.downY));

    if (p.mode === 'stem' && phaseRef.current === 'IDLE_STEM') {
      const stem = stemRef.current;
      if (stem.mode !== 'attached') return;

      const totalDx = pt.x - p.downX;
      const totalDy = pt.y - p.downY;
      stem.pullDx = totalDx;
      stem.pullDy = Math.min(10, totalDy);

      if (totalDy < -12) {
        idleNoStemPullMsRef.current = 0;
      }

      if (totalDy < STEM_SNAP_DY_THRESHOLD) {
        p.mode = 'none';
        triggerStemSnap();
      }
      return;
    }

    if (
      p.mode === 'peel' &&
      phaseRef.current === 'PEELING_SPIRAL' &&
      !peelCompletedRef.current
    ) {
      const m = metricsRef.current;
      const r = m.fruitDiameter * 0.5;

      // Zero-Jump Tap Guard: strictly require >= 6px drag before activating any petal
      if (!p.dragActivated) {
        if (p.maxMoveDist < PEEL_DRAG_THRESHOLD_PX) {
          return;
        }
        const dragDx = pt.x - p.downX;
        const dragDy = pt.y - p.downY;
        const picked = pickPetalForDrag(
          petalsRef.current,
          p.downX,
          p.downY,
          dragDx,
          dragDy,
          m.fruitCenterX,
          m.fruitCenterY,
          r,
        );
        if (!picked) return;

        picked.status = 'pulling';
        activePetalIdRef.current = picked.id;
        p.dragActivated = true;
        setIsPeelDragging(true);
        if (picked.id === 0) {
          setOnboardingDismissed(true);
        }
        soundEngine.startPeelLoop();
        maxBridge.hapticImpact('light');
        spawnRipple(p.downX, p.downY, '#FF6B00');
      }

      const activeId = activePetalIdRef.current;
      if (activeId === null) return;
      const petal = petalsRef.current[activeId];
      if (!petal || petal.status !== 'pulling') return;

      const instSpeed = stepDist / dtSec;
      p.smoothedSpeed = p.smoothedSpeed * 0.65 + instSpeed * 0.35;

      const outwardDelta = dx * petal.dirX + dy * petal.dirY;
      const outwardInstSpeed = outwardDelta / dtSec;
      p.smoothedOutwardSpeed = p.smoothedOutwardSpeed * 0.55 + outwardInstSpeed * 0.45;

      const prevRadial = Math.hypot(prevX - m.fruitCenterX, prevY - m.fruitCenterY);
      const curRadial = Math.hypot(pt.x - m.fruitCenterX, pt.y - m.fruitCenterY);
      const radialDelta = curRadial - prevRadial;

      const pullDistanceForSnap = r * PETAL_PULL_DISTANCE_RATIO;
      const blendedDelta = outwardDelta * 0.72 + Math.max(0, radialDelta) * 0.28;
      const stepProgress = clamp(blendedDelta / pullDistanceForSnap, -0.045, 0.085);
      petal.targetProgress = clamp(petal.targetProgress + stepProgress, 0, 1);

      // Gentle lateral bend perpendicular to petal outward axis, clamped strictly to [-0.35, 0.35]
      const latPx =
        (pt.x - m.fruitCenterX) * -petal.dirY + (pt.y - m.fruitCenterY) * petal.dirX;
      petal.targetLateralBend = clamp(latPx / (r * 1.45), -0.35, 0.35);

      if (stepProgress > 0.0005) {
        lastForwardProgressMsRef.current = now;
        soundEngine.updatePeelLoop(p.smoothedSpeed);

        // Emit citrus oil mist at the live tear crease during brisk drags
        const crease = getPetalCreaseCenter(petal, m.fruitCenterX, m.fruitCenterY, r);
        const emitted = oilPoolRef.current.tryEmitSpray(
          crease.x,
          crease.y,
          petal.dirX,
          petal.dirY,
          p.smoothedSpeed,
          now,
        );
        if (
          emitted &&
          p.smoothedSpeed > OIL_MIST_AUDIO_SPEED_PX_S &&
          now - lastOilAudioMsRef.current >= OIL_MIST_AUDIO_COOLDOWN_MS
        ) {
          lastOilAudioMsRef.current = now;
          const extAudio = soundEngine as unknown as { playPeelMist?: () => void };
          if (typeof extAudio.playPeelMist === 'function') {
            extAudio.playPeelMist();
          } else {
            soundEngine.playOilSpray(0.24);
          }
        }
      }

      // Snap-off when dragged past threshold
      if (petal.pullProgress >= PETAL_SNAP_PROGRESS || petal.targetProgress >= 0.8) {
        snapPetalOff(petal, dx / dtSec, dy / dtSec, now);
      }
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pointerRef.current;
    if (p.id !== e.pointerId) return;

    const mode = p.mode;
    const elapsedMs = performance.now() - p.downMs;
    const maxDist = p.maxMoveDist;
    const outwardSpeed = p.smoothedOutwardSpeed;
    const wasActivated = p.dragActivated;

    p.id = null;
    p.mode = 'none';
    p.smoothedSpeed = 0;
    p.smoothedOutwardSpeed = 0;
    p.dragActivated = false;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore if pointer capture already released
    }

    if (mode === 'squish') {
      squishRef.current.active = false;
      return;
    }

    if (mode === 'stem' && phaseRef.current === 'IDLE_STEM') {
      const stem = stemRef.current;
      if (stem.mode === 'attached') {
        if (elapsedMs < QUICK_TAP_MAX_MS && maxDist < QUICK_TAP_MAX_DIST) {
          stem.mode = 'auto_snap';
          stem.autoSnapElapsed = 0;
        }
      }
      return;
    }

    if (mode === 'peel' && phaseRef.current === 'PEELING_SPIRAL') {
      setIsPeelDragging(false);
      soundEngine.stopPeelLoop();

      const activeId = activePetalIdRef.current;
      activePetalIdRef.current = null;

      if (wasActivated && activeId !== null && !peelCompletedRef.current) {
        const petal = petalsRef.current[activeId];
        if (petal && petal.status === 'pulling') {
          const qualifiesFlick =
            petal.pullProgress >= PETAL_FLICK_PROGRESS &&
            outwardSpeed > PETAL_FLICK_SPEED_PX_S;
          if (petal.pullProgress >= PETAL_SNAP_PROGRESS || qualifiesFlick) {
            snapPetalOff(
              petal,
              petal.dirX * Math.max(220, outwardSpeed * 0.55),
              petal.dirY * Math.max(220, outwardSpeed * 0.55),
              performance.now(),
            );
          } else {
            // Early release: spring smoothly back onto the fruit via critically damped spring
            if (petal.pullProgress > 0.08) {
              abortCountRef.current += 1;
            }
            petal.status = 'attached';
            petal.targetProgress = 0;
            petal.targetLateralBend = 0;
          }
        }
      }
    }
  };

  const showPetal0Onboarding =
    phase === 'PEELING_SPIRAL' &&
    detachedCount === 0 &&
    !isPeelDragging &&
    !onboardingDismissed;

  return (
    <section
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        width: '100%',
        position: 'relative',
        userSelect: 'none',
        WebkitUserSelect: 'none',
      }}
    >
      <style>{`
        @keyframes mandaHandlePulse {
          0%, 100% { transform: scale(1); opacity: 0.92; }
          50% { transform: scale(1.12); opacity: 1; }
        }
        @keyframes mandaRippleExpand {
          0% { transform: scale(0.5); opacity: 0.65; }
          100% { transform: scale(2.4); opacity: 0; }
        }
        @keyframes mandaStemArrowBob {
          0%, 100% { transform: translateY(0px); opacity: 0.58; }
          50% { transform: translateY(-8px); opacity: 1; }
        }
        @keyframes mandaDashFlow {
          0% { stroke-dashoffset: 24; }
          100% { stroke-dashoffset: 0; }
        }
        @keyframes mandaPetalPillFloat {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-5px); }
        }
        @keyframes mandaHudSlideDown {
          0% { transform: translateY(-18px); opacity: 0; }
          100% { transform: translateY(0px); opacity: 1; }
        }
      `}</style>

      {/* Top HUD */}
      <header
        style={{
          padding: '12px 20px 6px',
          minHeight: 74,
          display: 'flex',
          alignItems: 'center',
          transform: isOutroGliding ? 'translateY(-24px)' : 'translateY(0px)',
          opacity: isOutroGliding ? 0 : 1,
          transition:
            'transform 310ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease-out',
        }}
      >
        {phase === 'PEELING_SPIRAL' ? (
          <div
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              animation: 'mandaHudSlideDown 300ms cubic-bezier(0.22, 1, 0.36, 1) both',
            }}
          >
            {/* Citrus peel wedge icon */}
            <svg
              width="34"
              height="38"
              viewBox="0 0 36 40"
              fill="none"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <path
                d="M19.5 4C13.5 4 10 7.2 11 10.6C12 14 25 13.6 25.5 18.2C26 22.8 11 22.4 10.5 27.2C10 31.6 17.5 34.5 23.5 32.5"
                stroke="#F5EFE4"
                strokeWidth="7.5"
                strokeLinecap="round"
              />
              <path
                d="M19.5 4C13.5 4 10 7.2 11 10.6C12 14 25 13.6 25.5 18.2C26 22.8 11 22.4 10.5 27.2C10 31.6 17.5 34.5 23.5 32.5"
                stroke="#FF6B00"
                strokeWidth="4.6"
                strokeLinecap="round"
              />
              <path
                d="M12.2 10.2C14.8 12.2 21.8 13 24.4 16.4"
                stroke="#FFA347"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <path
                d="M11.6 26.8C13.8 29.8 18.8 31.6 22.6 31.4"
                stroke="#D95300"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>

            <div style={{ flex: 1, minWidth: 0 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 7,
                }}
              >
                <span
                  className="tabular-nums"
                  style={{
                    fontSize: 16,
                    fontWeight: 700,
                    letterSpacing: '0.01em',
                    color: 'var(--ink-primary)',
                  }}
                >
                  КОЖУРА: {peelPercent}%
                </span>

                <span
                  className="tabular-nums"
                  style={{
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                    color: 'var(--max-cobalt)',
                    backgroundColor: 'rgba(36, 99, 235, 0.1)',
                    border: '1px solid rgba(36, 99, 235, 0.22)',
                    borderRadius: 999,
                    padding: '2px 9px',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {detachedCount} из {PETAL_COUNT}
                </span>
              </div>

              {/* Continuous Cobalt #2463EB progress bar */}
              <div
                role="progressbar"
                aria-valuenow={peelPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                style={{
                  width: '100%',
                  height: 8,
                  borderRadius: 999,
                  backgroundColor: 'rgba(24, 24, 27, 0.1)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    width: `${peelPercent}%`,
                    height: '100%',
                    borderRadius: 999,
                    backgroundColor: 'var(--max-cobalt)',
                    transition: 'width 60ms linear',
                  }}
                />
              </div>
            </div>
          </div>
        ) : (
          <div
            style={{
              width: '100%',
              display: 'flex',
              justifyContent: 'center',
            }}
          >
            <span
              style={{
                fontSize: 12,
                fontWeight: 600,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
                color: 'var(--ink-muted)',
                backgroundColor: 'rgba(24, 24, 27, 0.05)',
                borderRadius: 999,
                padding: '5px 12px',
              }}
            >
              Свежий мандарин готов
            </span>
          </div>
        )}
      </header>

      {/* Interactive 60fps Canvas + Crisp SVG Overlay Stage */}
      <div
        ref={stageRef}
        className="touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
        style={{
          flex: 1,
          position: 'relative',
          width: '100%',
          minHeight: 320,
          cursor: phase === 'PEELING_SPIRAL' ? (isPeelDragging ? 'grabbing' : 'grab') : 'pointer',
        }}
      >
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 1,
            display: 'block',
            pointerEvents: 'none',
          }}
        />

        {/* Crisp Vector SVG Overlay */}
        {svgOverlay.visible && (
          <svg
            width="100%"
            height="100%"
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 5,
              pointerEvents: 'none',
              overflow: 'visible',
            }}
          >
            <defs>
              <filter id="mandaArrowGlow" x="-40%" y="-40%" width="180%" height="180%">
                <feGaussianBlur stdDeviation="2.5" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Phase 0 Immediate Zero-Delay Upward Pull Arrow & ДЁРГАЙ ↑ Cue */}
            {phase === 'IDLE_STEM' && showStemHint && (
              <g transform={`translate(${svgOverlay.stemHintX}, ${svgOverlay.stemHintY})`}>
                <g style={{ animation: 'mandaStemArrowBob 1.3s ease-in-out infinite' }}>
                  <rect
                    x="-46"
                    y="-15"
                    width="92"
                    height="30"
                    rx="15"
                    fill="rgba(250, 246, 238, 0.92)"
                    stroke="rgba(31, 110, 67, 0.48)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="0"
                    y="4.5"
                    textAnchor="middle"
                    fill="#1F6E43"
                    fontSize="12"
                    fontWeight="800"
                    letterSpacing="0.06em"
                    style={{ fontFamily: 'Onest, system-ui, sans-serif' }}
                  >
                    ДЁРГАЙ ↑
                  </text>
                </g>
              </g>
            )}

            {/* Phase 1 Unmistakable Onboarding over Petal #0 (upper-right crown) */}
            {showPetal0Onboarding && (
              <g>
                {/* Animated glowing dashed outward arrow along Petal #0 axis */}
                <line
                  x1={svgOverlay.petal0RingX}
                  y1={svgOverlay.petal0RingY}
                  x2={svgOverlay.petal0ArrowEndX}
                  y2={svgOverlay.petal0ArrowEndY}
                  stroke="#FFFFFF"
                  strokeWidth="5"
                  strokeLinecap="round"
                  strokeDasharray="7 7"
                  opacity="0.72"
                  filter="url(#mandaArrowGlow)"
                  style={{ animation: 'mandaDashFlow 0.85s linear infinite' }}
                />
                <line
                  x1={svgOverlay.petal0RingX}
                  y1={svgOverlay.petal0RingY}
                  x2={svgOverlay.petal0ArrowEndX}
                  y2={svgOverlay.petal0ArrowEndY}
                  stroke="#2463EB"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeDasharray="7 7"
                  style={{ animation: 'mandaDashFlow 0.85s linear infinite' }}
                />

                {/* Arrowhead at outward tip */}
                <g
                  transform={`translate(${svgOverlay.petal0ArrowEndX}, ${svgOverlay.petal0ArrowEndY}) rotate(${svgOverlay.petal0AngleDeg})`}
                >
                  <path
                    d="M-8 -6L2 0L-8 6"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="4.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M-8 -6L2 0L-8 6"
                    fill="none"
                    stroke="#2463EB"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>

                {/* Pulsing grab ring near inner crown start */}
                <g transform={`translate(${svgOverlay.petal0RingX}, ${svgOverlay.petal0RingY})`}>
                  <g
                    style={{
                      animation: 'mandaHandlePulse 1.4s ease-in-out infinite',
                      transformOrigin: '0px 0px',
                    }}
                  >
                    <circle
                      cx="0"
                      cy="0"
                      r="20"
                      fill="rgba(255, 255, 255, 0.56)"
                      stroke="#2463EB"
                      strokeWidth="2.6"
                    />
                    <circle
                      cx="0"
                      cy="0"
                      r="12"
                      fill="rgba(36, 99, 235, 0.16)"
                      stroke="rgba(255, 255, 255, 0.92)"
                      strokeWidth="1.6"
                    />
                    <circle cx="0" cy="0" r="4" fill="#2463EB" />
                  </g>
                </g>

                {/* Floating pill: ТЯНИ КОЖУРУ НАРУЖУ ↗ */}
                <g transform={`translate(${svgOverlay.petal0PillX}, ${svgOverlay.petal0PillY})`}>
                  <g style={{ animation: 'mandaPetalPillFloat 1.5s ease-in-out infinite' }}>
                    <rect
                      x="-98"
                      y="-16"
                      width="196"
                      height="32"
                      rx="16"
                      fill="rgba(250, 246, 238, 0.96)"
                      stroke="rgba(36, 99, 235, 0.45)"
                      strokeWidth="1.6"
                    />
                    <text
                      x="0"
                      y="4.5"
                      textAnchor="middle"
                      fill="#2463EB"
                      fontSize="11.5"
                      fontWeight="800"
                      letterSpacing="0.04em"
                      style={{ fontFamily: 'Onest, system-ui, sans-serif' }}
                    >
                      ТЯНИ КОЖУРУ НАРУЖУ ↗
                    </text>
                  </g>
                </g>
              </g>
            )}

            {/* Expanding Haptic Ring Ripples */}
            {ripples.map((rp) => (
              <g key={rp.id} transform={`translate(${rp.x}, ${rp.y})`}>
                <circle
                  cx="0"
                  cy="0"
                  r="18"
                  fill="none"
                  stroke={rp.color}
                  strokeWidth="2"
                  style={{
                    transformOrigin: '0px 0px',
                    animation: 'mandaRippleExpand 500ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
                  }}
                />
              </g>
            ))}
          </svg>
        )}
      </div>

      {/* Bottom Editorial Title & Caption */}
      <footer
        style={{
          padding: '6px 20px 26px',
          textAlign: 'center',
          pointerEvents: 'none',
          transform: isOutroGliding ? 'translateY(24px)' : 'translateY(0px)',
          opacity: isOutroGliding ? 0 : 1,
          transition:
            'transform 310ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease-out',
        }}
      >
        <h2
          style={{
            margin: 0,
            fontSize: phase === 'IDLE_STEM' ? 24 : 27,
            fontWeight: 800,
            letterSpacing: '-0.02em',
            lineHeight: 1.15,
            color: 'var(--ink-primary)',
            textTransform: 'uppercase',
          }}
        >
          {phase === 'IDLE_STEM' ? 'ЧИСТИМ МАНДАРИН' : 'СРЫВАЙ КОЖУРУ'}
        </h2>
        <p
          style={{
            margin: '8px 0 0',
            fontSize: 15,
            fontWeight: 500,
            color: 'var(--ink-muted)',
          }}
        >
          {phase === 'IDLE_STEM'
            ? 'Потяни веточку вверх'
            : detachedCount === 0
              ? 'Потяни край кожуры от центра наружу'
              : 'Отлично! Снимай остальные кусочки'}
        </p>
      </footer>
    </section>
  );
};

export default PhaseIdleAndPeel;
