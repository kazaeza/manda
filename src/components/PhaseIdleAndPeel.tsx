import React, { useEffect, useRef, useState } from 'react';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { OilParticlePool } from '../engine/oilParticles';
import {
  ActivePeelRibbon,
  MIN_VISIBLE_PEEL_SPAN,
  SPIRAL_TURNS,
  evaluateSpiral,
  getTotalSpiralArcLength,
  renderDetachedRibbons,
  updateDetachedRibbons,
  type DeskLayout,
  type DetachedRibbon,
  type RibbonTextures,
} from '../engine/peelRibbon';
import {
  ASSET_URLS,
  getCachedImage,
  getSpriteDrawSize,
  getStageMetrics,
  loadImage,
  type StageMetrics,
} from '../engine/sceneLayout';
import { raggedCitrusOffset } from '../engine/simplexNoise';
import type { PhaseIdleAndPeelProps } from '../types/game';

const MAGNETIC_CAPTURE_RADIUS = 92;
const PEEL_BREAK_MIN_SPAN = 0.035;
const HAPTIC_TICK_STEP_T = 0.065;
const POP_OFF_START_T = 0.92;
const POP_OFF_AUTO_SNAP_T = 0.955;
const PEEL_AUDIO_PAUSE_DECAY_MS = 120;
const OIL_MIST_AUDIO_SPEED_PX_S = 380;
const OIL_MIST_AUDIO_COOLDOWN_MS = 520;
const ENTRANCE_DURATION_MS = 420;
const OUTRO_GLIDE_START_MS = 420;
const OUTRO_TOTAL_MS = 750;
const STEM_SNAP_DY_THRESHOLD = -38;
const QUICK_TAP_MAX_MS = 220;
const QUICK_TAP_MAX_DIST = 10;
const AUTO_SNAP_DURATION_MS = 260;
const STEM_HINT_DELAY_MS = 0;
const PEEL_COMPLETE_T = 0.99;
const PEEL_DRAG_THRESHOLD_PX = 6;
const MAX_PEEL_DT_PER_EVENT = 0.032;
const MIN_ANGULAR_RADIUS_RATIO = 0.38;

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
  // Ballistic flight state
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
  handleX: number;
  handleY: number;
  handleAngleDeg: number;
  stemHintX: number;
  stemHintY: number;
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

/**
 * Draws a ragged simplex-noise polygon stamp on the offscreen peel canvas.
 */
function traceRaggedBrush(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  baseRadius: number,
  noiseSeed: number,
  amplitude: number,
): void {
  const segments = 20;
  ctx.beginPath();
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const offset = raggedCitrusOffset(noiseSeed + i * 0.65, amplitude);
    const r = Math.max(4, baseRadius + offset);
    const px = x + Math.cos(a) * r;
    const py = y + Math.sin(a) * r;
    if (i === 0) {
      ctx.moveTo(px, py);
    } else {
      ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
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

  // React UI state (kept lean: only updates on integer % change or discrete events)
  const [peelPercent, setPeelPercent] = useState(0);
  const [idealSpiral, setIdealSpiral] = useState(true);
  const [showStemHint, setShowStemHint] = useState(phase === 'IDLE_STEM');
  const [isPeelDragging, setIsPeelDragging] = useState(false);
  const [isOutroGliding, setIsOutroGliding] = useState(false);
  const [ripples, setRipples] = useState<HapticRipple[]>([]);
  const [svgOverlay, setSvgOverlay] = useState<SvgOverlayState>({
    handleX: 0,
    handleY: 0,
    handleAngleDeg: 0,
    stemHintX: 0,
    stemHintY: 0,
    visible: false,
  });

  // Mutable engine refs (zero React re-renders during 60fps loop)
  const metricsRef = useRef<StageMetrics>(getStageMetrics(360, 520));
  const offscreenPeelRef = useRef<HTMLCanvasElement | null>(null);
  const offscreenBuiltSizeRef = useRef<{ w: number; h: number; dpr: number; hasImg: boolean }>({
    w: 0,
    h: 0,
    dpr: 1,
    hasImg: false,
  });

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

  const texturesRef = useRef<RibbonTextures>({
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

  // Peel progress & physics refs
  const peelTRef = useRef(0);
  const segmentStartTRef = useRef(0);
  const idealSpiralRef = useRef(true);
  const peelStartMsRef = useRef<number>(0);
  const peelCompletedRef = useRef(false);
  const popOffFinishingRef = useRef(false);
  const lastHapticTickTRef = useRef(0);
  const lastForwardProgressMsRef = useRef(0);
  const lastOilAudioMsRef = useRef(-1000);
  const detachSlotCounterRef = useRef(0);
  const completeTimeoutRef = useRef<number | null>(null);

  // Tactile fruit micro-recoil while gripping/peeling
  const recoilRef = useRef({
    x: 0,
    y: 0,
    rot: 0,
    scaleX: 1,
    scaleY: 1,
  });

  // Choreographed entrance (420ms) & Phase 1 -> Phase 2 outro (750ms)
  const entranceActiveRef = useRef(phase === 'IDLE_STEM');
  const entranceElapsedMsRef = useRef(0);
  const outroActiveRef = useRef(false);
  const outroElapsedMsRef = useRef(0);
  const outroGlideTriggeredRef = useRef(false);

  const activeRibbonRef = useRef<ActivePeelRibbon>(new ActivePeelRibbon());
  const detachedRibbonsRef = useRef<DetachedRibbon[]>([]);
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
    dragActivated: false,
  });

  const idleNoStemPullMsRef = useRef(0);
  const stemHintShownRef = useRef(phase === 'IDLE_STEM');
  const rippleCounterRef = useRef(0);

  const spawnRipple = (x: number, y: number, color = '#2463EB') => {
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

  /**
   * Stamps a ragged simplex-noise peel erasure step onto the offscreen peel canvas,
   * leaving a 4-6px creamy #F5EFE4 inner pith rim along the fresh tear boundary.
   */
  const erasePeelStepOnOffscreen = (
    tVal: number,
    m: StageMetrics,
  ): void => {
    const offscreen = offscreenPeelRef.current;
    if (!offscreen) return;
    const octx = offscreen.getContext('2d');
    if (!octx) return;

    const r = m.fruitDiameter * 0.5;
    const pt = evaluateSpiral(tVal, m.fruitCenterX, m.fruitCenterY, r);
    // Brush radius tailored for generous 1.85-turn spiral so every pass uncovers big juicy swaths with zero slivers
    const eraseRadius = Math.max(30, r * 0.34);
    const pithRimWidth = 4.5; // 4.5px #F5EFE4 creamy inner pith cut rim
    const noiseSeed = tVal * 95;

    // Trail the eraser slightly behind P(t) along -tangent so p[0] of the Verlet ribbon
    // and the cobalt drag handle sit right on the fresh #F5EFE4 orange rind tear lip
    // instead of floating inside already-peeled pulp!
    const finishEase = 1 - clamp((tVal - 0.92) / 0.08, 0, 1);
    const trailDist = eraseRadius * 0.78 * finishEase;
    const eraseX = pt.x - pt.tx * trailDist;
    const eraseY = pt.y - pt.ty * trailDist;

    octx.save();
    octx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);

    // 1) Paint creamy #F5EFE4 inner pith rim onto existing peel pixels only (source-atop)
    octx.globalCompositeOperation = 'source-atop';
    octx.fillStyle = '#F5EFE4';
    traceRaggedBrush(octx, eraseX, eraseY, eraseRadius + pithRimWidth, noiseSeed, 4.4);
    octx.fill();

    // 2) Punch out the peeled swath with ragged simplex-noise edge (destination-out)
    octx.globalCompositeOperation = 'destination-out';
    octx.fillStyle = '#000000';
    traceRaggedBrush(octx, eraseX, eraseY, eraseRadius, noiseSeed + 0.35, 3.8);
    octx.fill();

    octx.restore();
  };

  /**
   * Rebuilds the offscreen Layer 2 peel canvas (on resize, phase reset, or when wholePeel loads)
   * and replays any existing peel progress [0..t].
   */
  const rebuildOffscreenPeel = (m: StageMetrics): void => {
    let off = offscreenPeelRef.current;
    if (!off) {
      off = document.createElement('canvas');
      offscreenPeelRef.current = off;
    }

    const pixelW = Math.max(1, Math.round(m.width * m.dpr));
    const pixelH = Math.max(1, Math.round(m.height * m.dpr));
    off.width = pixelW;
    off.height = pixelH;

    const octx = off.getContext('2d');
    if (!octx) return;

    octx.save();
    octx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
    octx.clearRect(0, 0, m.width, m.height);

    const wholeImg = imagesRef.current.wholePeel;
    if (wholeImg && wholeImg.complete && wholeImg.naturalWidth > 0) {
      const drawSize = getSpriteDrawSize(m.fruitDiameter);
      octx.drawImage(
        wholeImg,
        m.fruitCenterX - drawSize * 0.5,
        m.fruitCenterY - drawSize * 0.5,
        drawSize,
        drawSize,
      );
      offscreenBuiltSizeRef.current = { w: m.width, h: m.height, dpr: m.dpr, hasImg: true };
    } else {
      drawFallbackWholeFruit(octx, m.fruitCenterX, m.fruitCenterY, m.fruitDiameter * 0.5);
      offscreenBuiltSizeRef.current = { w: m.width, h: m.height, dpr: m.dpr, hasImg: false };
    }
    octx.restore();

    // Replay already-peeled spiral progress if rebuilding mid-peel
    const currentT = peelTRef.current;
    if (currentT >= PEEL_COMPLETE_T) {
      octx.clearRect(0, 0, pixelW, pixelH);
    } else if (currentT > MIN_VISIBLE_PEEL_SPAN) {
      const steps = Math.max(12, Math.ceil(currentT / 0.008));
      for (let i = 0; i <= steps; i++) {
        erasePeelStepOnOffscreen((currentT * i) / steps, m);
      }
    }
  };

  /**
   * Refreshes the SVG overlay coordinates (dashed remaining spiral + cobalt drag handle).
   */
  const syncSvgOverlay = (m: StageMetrics) => {
    const r = m.fruitDiameter * 0.5;
    const t = peelTRef.current;
    const pt = evaluateSpiral(t, m.fruitCenterX, m.fruitCenterY, r);
    const { crownX, crownY } = getStemAnchors(m);

    setSvgOverlay({
      handleX: pt.x,
      handleY: pt.y,
      handleAngleDeg: (Math.atan2(pt.ty, pt.tx) * 180) / Math.PI,
      stemHintX: crownX + m.fruitDiameter * 0.05,
      stemHintY: Math.max(36, crownY - m.fruitDiameter * 0.48),
      visible: m.width > 10 && m.height > 10,
    });
  };

  // Load images asynchronously without caching broken loads (loadImage handles eviction on error)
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

          // Update ribbon CanvasPatterns when textures arrive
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

          if (key === 'wholePeel') {
            rebuildOffscreenPeel(metricsRef.current);
          }
        })
        .catch(() => {
          // Graceful warm fallback remains active; broken loads are not cached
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

  const getDeskLayout = (m: StageMetrics): DeskLayout => ({
    fruitCenterX: m.fruitCenterX,
    fruitCenterY: m.fruitCenterY,
    fruitRadius: m.fruitDiameter * 0.5,
    stageWidth: m.width,
    stageHeight: m.height,
  });

  const finishPeelComplete = (now: number) => {
    if (peelCompletedRef.current) return;
    const m = metricsRef.current;

    peelTRef.current = 1;
    peelCompletedRef.current = true;
    popOffFinishingRef.current = false;
    pointerRef.current.mode = 'none';
    setIsPeelDragging(false);
    setPeelPercent(100);
    soundEngine.stopPeelLoop();
    soundEngine.playPeelBreak();
    maxBridge.hapticNotification('success');

    // Relieved spring bounce squish on final pop-off
    squishRef.current.active = false;
    squishRef.current.velX += 2.3;
    squishRef.current.velY -= 1.9;

    // Finish clearing offscreen peel mask cleanly
    const off = offscreenPeelRef.current;
    if (off) {
      const octx = off.getContext('2d');
      octx?.clearRect(0, 0, off.width, off.height);
    }

    // Snap the final peel curl free into a dramatic coiled desk ribbon
    const finalRibbon = activeRibbonRef.current.detach(
      getDeskLayout(m),
      idealSpiralRef.current,
      detachSlotCounterRef.current++,
    );
    if (finalRibbon) {
      detachedRibbonsRef.current.push(finalRibbon);
    }

    // Begin 750ms choreographed outro (0-420ms: curl tumbles & fruit bounces; 420-750ms: HUD & desk items glide off edges)
    outroActiveRef.current = true;
    outroElapsedMsRef.current = 0;
    outroGlideTriggeredRef.current = false;
    setIsOutroGliding(false);

    syncSvgOverlay(m);

    const durationMs = Math.max(
      400,
      Math.round(performance.now() - (peelStartMsRef.current || now)),
    );
    const isIdeal = idealSpiralRef.current;

    if (completeTimeoutRef.current !== null) {
      window.clearTimeout(completeTimeoutRef.current);
    }
    completeTimeoutRef.current = window.setTimeout(() => {
      onPeelCompleteRef.current({
        idealSpiral: isIdeal,
        durationMs,
      });
    }, OUTRO_TOTAL_MS);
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
      peelTRef.current = 0;
      segmentStartTRef.current = 0;
      idealSpiralRef.current = true;
      peelCompletedRef.current = false;
      popOffFinishingRef.current = false;
      lastHapticTickTRef.current = 0;
      lastForwardProgressMsRef.current = 0;
      detachSlotCounterRef.current = 0;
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
      setIdealSpiral(true);
      setIsPeelDragging(false);
      setIsOutroGliding(false);

      activeRibbonRef.current.reset(true);
      detachedRibbonsRef.current = [];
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

      rebuildOffscreenPeel(m);
      syncSvgOverlay(m);
    } else if (phase === 'PEELING_SPIRAL') {
      peelStartMsRef.current = performance.now();
      peelTRef.current = 0;
      segmentStartTRef.current = 0;
      idealSpiralRef.current = true;
      peelCompletedRef.current = false;
      popOffFinishingRef.current = false;
      lastHapticTickTRef.current = 0;
      lastForwardProgressMsRef.current = performance.now();
      detachSlotCounterRef.current = 0;
      outroActiveRef.current = false;
      outroElapsedMsRef.current = 0;
      outroGlideTriggeredRef.current = false;
      entranceActiveRef.current = false;
      recoilRef.current = { x: 0, y: 0, rot: 0, scaleX: 1, scaleY: 1 };

      setPeelPercent(0);
      setIdealSpiral(true);
      setShowStemHint(false);
      setIsOutroGliding(false);

      // Keep peel ribbon strictly hidden at peeledSpan === 0 (ZERO pre-touch rag/tab!)
      activeRibbonRef.current.reset(true);
      detachedRibbonsRef.current = [];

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

      rebuildOffscreenPeel(m);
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

      const prev = offscreenBuiltSizeRef.current;
      if (prev.w !== m.width || prev.h !== m.height || prev.dpr !== m.dpr) {
        rebuildOffscreenPeel(m);
        if (phaseRef.current === 'PEELING_SPIRAL' && !peelCompletedRef.current) {
          const currentSpan = Math.max(0, peelTRef.current - segmentStartTRef.current);
          if (currentSpan > MIN_VISIBLE_PEEL_SPAN) {
            const rNow = m.fruitDiameter * 0.5;
            const anchorNow = evaluateSpiral(peelTRef.current, m.fruitCenterX, m.fruitCenterY, rNow);
            activeRibbonRef.current.initTabAt(anchorNow, rNow, currentSpan);
          } else {
            activeRibbonRef.current.reset(true);
          }
        }
      }
      syncSvgOverlay(m);
    };

    updateCanvasSize();
    const ro = new ResizeObserver(updateCanvasSize);
    ro.observe(stageEl);

    let rafId = 0;
    let lastTime = performance.now();

    const frame = (now: number) => {
      const dtMs = Math.min(33, Math.max(1, now - lastTime));
      const dtSec = dtMs / 1000;
      lastTime = now;

      const m = metricsRef.current;
      const r = m.fruitDiameter * 0.5;
      const drawSize = getSpriteDrawSize(m.fruitDiameter);

      // 1. Update squish damped spring (stiffness = 260, damping = 14)
      const sq = squishRef.current;
      if (sq.active) {
        // Smoothly ease toward pressed squish target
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

      // 2. Update Phase 0 anti-frustration timer & stem physics
      const stem = stemRef.current;
      if (phaseRef.current === 'IDLE_STEM' && stem.mode === 'attached') {
        if (pointerRef.current.mode !== 'stem') {
          idleNoStemPullMsRef.current += dtMs;
          if (idleNoStemPullMsRef.current >= STEM_HINT_DELAY_MS && !stemHintShownRef.current) {
            stemHintShownRef.current = true;
            setShowStemHint(true);
          }
        }
        // Spring pull back to 0 if not pulling
        if (pointerRef.current.mode !== 'stem') {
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
        // Ballistic parabolic arc to bottom-left desk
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

      // 3. Choreographed mount entrance (420ms spring slide + gentle roll onto paper table)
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

      // 4. Choreographed 750ms Phase 1 -> Phase 2 outro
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

      // 5. Final 8% magnetic pop-off auto-finish smoothing
      if (
        phaseRef.current === 'PEELING_SPIRAL' &&
        popOffFinishingRef.current &&
        !peelCompletedRef.current
      ) {
        const curT = peelTRef.current;
        const stepT = Math.min(1 - curT, dtSec * 0.65);
        const nextT = Math.min(1, curT + stepT);
        const substeps = Math.max(1, Math.ceil((nextT - curT) / 0.006));
        for (let s = 1; s <= substeps; s++) {
          erasePeelStepOnOffscreen(curT + ((nextT - curT) * s) / substeps, m);
        }
        peelTRef.current = nextT;
        const pct = Math.min(100, Math.round(nextT * 100));
        setPeelPercent((prev) => (prev !== pct ? pct : prev));
        syncSvgOverlay(m);
        if (nextT >= PEEL_COMPLETE_T) {
          finishPeelComplete(now);
        }
      }

      // 6. Update Phase 1 Verlet ribbon, tactile fruit recoil, detached curls, and oil particles
      const anchor = evaluateSpiral(peelTRef.current, m.fruitCenterX, m.fruitCenterY, r);
      const draggingPeel =
        phaseRef.current === 'PEELING_SPIRAL' &&
        pointerRef.current.mode === 'peel' &&
        !peelCompletedRef.current;

      // Tactile fruit micro-recoil (±1.5°, ±2.5px pull bias toward tear point while gripping)
      const rec = recoilRef.current;
      let targetRecX = 0;
      let targetRecY = 0;
      let targetRecRot = 0;
      let targetRecSx = 1;
      let targetRecSy = 1;
      if (draggingPeel) {
        const ptrPullX = clamp((pointerRef.current.lastX - anchor.x) / 90, -1, 1);
        const ptrPullY = clamp((pointerRef.current.lastY - anchor.y) / 90, -1, 1);
        targetRecX = clamp(((anchor.x - m.fruitCenterX) / r) * 1.8 + ptrPullX * 0.9, -2.5, 2.5);
        targetRecY = clamp(((anchor.y - m.fruitCenterY) / r) * 1.8 + ptrPullY * 0.9, -2.5, 2.5);
        const torque =
          (anchor.x - m.fruitCenterX) * (pointerRef.current.lastY - anchor.y) -
          (anchor.y - m.fruitCenterY) * (pointerRef.current.lastX - anchor.x);
        targetRecRot = clamp(torque / (r * 135), -1, 1) * ((1.5 * Math.PI) / 180);
        targetRecSx = 1.012;
        targetRecSy = 0.989;
      }
      const recLerp = 1 - Math.exp((outroActiveRef.current ? -24 : -16) * dtSec);
      rec.x += (targetRecX - rec.x) * recLerp;
      rec.y += (targetRecY - rec.y) * recLerp;
      rec.rot += (targetRecRot - rec.rot) * recLerp;
      rec.scaleX += (targetRecSx - rec.scaleX) * recLerp;
      rec.scaleY += (targetRecSy - rec.scaleY) * recLerp;

      if (phaseRef.current === 'PEELING_SPIRAL' && !peelCompletedRef.current) {
        activeRibbonRef.current.update({
          anchor: {
            ...anchor,
            x: anchor.x + rec.x,
            y: anchor.y + rec.y,
          },
          pointerX: pointerRef.current.lastX,
          pointerY: pointerRef.current.lastY,
          isDragging: draggingPeel,
          peeledSpan: Math.max(0, peelTRef.current - segmentStartTRef.current),
          fruitRadius: r,
          dtSec,
        });

        // Smoothly decay peel loop audio ONLY when forward progress pauses for > 120ms
        if (draggingPeel && now - lastForwardProgressMsRef.current > PEEL_AUDIO_PAUSE_DECAY_MS) {
          pointerRef.current.smoothedSpeed *= Math.exp(-10 * dtSec);
          soundEngine.updatePeelLoop(pointerRef.current.smoothedSpeed);
        }
      }

      if (detachedRibbonsRef.current.length > 0) {
        updateDetachedRibbons(detachedRibbonsRef.current, getDeskLayout(m), dtSec);
      }

      oilPoolRef.current.update(dtSec);

      // ==================== RENDER (4-Layer 2D Canvas) ====================
      ctx.save();
      ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);
      ctx.clearRect(0, 0, m.width, m.height);

      // Soft studio contact shadow beneath fruit (tracks entrance & subtle recoil)
      const fruitOffsetX = entranceX + rec.x;
      const fruitOffsetY = entranceY + rec.y;
      const totalScaleX = sq.scaleX * rec.scaleX;
      const totalScaleY = sq.scaleY * rec.scaleY;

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

      // Resting detached stem trophy on bottom-left desk (glides outward during 420-750ms outro)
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

      // Detached fallen Verlet peel curls resting around left/right/bottom margins of fruit
      if (detachedRibbonsRef.current.length > 0) {
        renderDetachedRibbons(ctx, detachedRibbonsRef.current, texturesRef.current, outroGlideT);
      }

      // Fruit body transform (entrance roll + recoil micro-lean + squish around exact center)
      ctx.save();
      ctx.translate(m.fruitCenterX + fruitOffsetX, m.fruitCenterY + fruitOffsetY);
      ctx.rotate(entranceRot + rec.rot);
      ctx.scale(totalScaleX, totalScaleY);
      ctx.translate(-m.fruitCenterX, -m.fruitCenterY);

      // LAYER 1: mandarin_albedo_base.webp (pixel-aligned under Layer 2)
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

      // LAYER 2: Offscreen peel canvas with 3mm rind thickness inner-shadow pass clipped to fruit radius
      const offPeel = offscreenPeelRef.current;
      if (offPeel && offPeel.width > 0 && offPeel.height > 0 && !peelCompletedRef.current) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(m.fruitCenterX, m.fruitCenterY, r * 1.01, r * 0.96, 0, 0, Math.PI * 2);
        ctx.clip();

        // Warm 3mm cut-depth shadow beneath remaining orange rind & its 4.5px #F5EFE4 pith rim
        ctx.shadowColor = 'rgba(55, 20, 0, 0.26)';
        ctx.shadowOffsetX = 2 * m.dpr;
        ctx.shadowOffsetY = 4 * m.dpr;
        ctx.shadowBlur = 3.5 * m.dpr;
        ctx.drawImage(offPeel, 0, 0, m.width, m.height);

        // Remaining dashed spiral guide [t..1] rendered on canvas UNDER ActivePeelRibbon,
        // clipped cleanly to the fruit interior and tracked with fruitOffset/recoil/entrance
        if (phaseRef.current === 'PEELING_SPIRAL' && peelTRef.current < PEEL_COMPLETE_T) {
          const startT = clamp(peelTRef.current, 0, 1);
          const span = 1 - startT;
          const samples = Math.max(10, Math.ceil(88 * span));
          ctx.shadowColor = 'transparent';
          ctx.shadowBlur = 0;
          ctx.shadowOffsetX = 0;
          ctx.shadowOffsetY = 0;
          ctx.beginPath();
          for (let i = 0; i <= samples; i++) {
            const st = startT + (span * i) / samples;
            const spt = evaluateSpiral(st, m.fruitCenterX, m.fruitCenterY, r);
            if (i === 0) {
              ctx.moveTo(spt.x, spt.y);
            } else {
              ctx.lineTo(spt.x, spt.y);
            }
          }
          ctx.strokeStyle = 'rgba(99, 96, 90, 0.52)';
          ctx.lineWidth = 1.5;
          ctx.lineCap = 'round';
          ctx.setLineDash([4, 5]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      ctx.restore();

      // Attached or auto-snapping stem rendered dead-center on the green calyx star (follows entrance & squish)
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

        drawStemAt(
          ctx,
          drawX,
          drawY,
          m.fruitDiameter * 0.5,
          stemTilt,
          stemScaleY,
          false,
        );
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

      // LAYER 3: Rigid-elastic curved peel ribbon (strictly hidden until peeledSpan > 0.008)
      if (
        phaseRef.current === 'PEELING_SPIRAL' &&
        !peelCompletedRef.current &&
        peelTRef.current - segmentStartTRef.current > MIN_VISIBLE_PEEL_SPAN
      ) {
        activeRibbonRef.current.render(ctx, texturesRef.current);
      }

      // LAYER 4: Citrus essential oil spray & refractive glass droplets
      oilPoolRef.current.render(ctx);

      ctx.restore();

      rafId = window.requestAnimationFrame(frame);
    };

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
      // Generous >= 96x96 CSS px stem hitbox covering both calyx star and leaf crown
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
          dragActivated: false,
        };
      }
      return;
    }

    // Phase 1: PEELING_SPIRAL
    if (phaseRef.current === 'PEELING_SPIRAL' && !peelCompletedRef.current) {
      const r = m.fruitDiameter * 0.5;
      const activePt = evaluateSpiral(peelTRef.current, m.fruitCenterX, m.fruitCenterY, r);
      const distToActive = Math.hypot(pt.x - activePt.x, pt.y - activePt.y);

      // Magnetic capture within ±92px of active point P(t) OR anywhere along the active peel ribbon
      if (
        distToActive <= MAGNETIC_CAPTURE_RADIUS ||
        activeRibbonRef.current.hitTest(pt.x, pt.y, 26)
      ) {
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
          dragActivated: false,
        };
        lastForwardProgressMsRef.current = now;
        maxBridge.hapticImpact('light');
        spawnRipple(activePt.x, activePt.y, '#2463EB');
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
        // User is actively pulling upward -> reset anti-frustration idle timer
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
      !peelCompletedRef.current &&
      !popOffFinishingRef.current
    ) {
      // Require genuine drag threshold (>= 6px from pointerdown) so tapping anywhere stays at 0%
      if (!p.dragActivated) {
        if (p.maxMoveDist < PEEL_DRAG_THRESHOLD_PX) {
          return;
        }
        p.dragActivated = true;
        setIsPeelDragging(true);
        soundEngine.startPeelLoop();
      }

      const m = metricsRef.current;
      const r = m.fruitDiameter * 0.5;
      const instSpeed = stepDist / dtSec;
      p.smoothedSpeed = p.smoothedSpeed * 0.65 + instSpeed * 0.35;

      const curT = peelTRef.current;
      const sample = evaluateSpiral(curT, m.fruitCenterX, m.fruitCenterY, r);
      const totalSpiralArcLength = getTotalSpiralArcLength(r);

      // Smooth zero-spike progress math:
      // (a) tangent projection dx * tx + dy * ty
      const tangentPx = dx * sample.tx + dy * sample.ty;

      // (b) smooth angular sweep dTheta ONLY outside center singularity (r >= 0.38 * fruitRadius)
      const prevR = Math.hypot(prevX - m.fruitCenterX, prevY - m.fruitCenterY);
      const curR = Math.hypot(pt.x - m.fruitCenterX, pt.y - m.fruitCenterY);
      let angularForwardPx = 0;
      if (prevR >= r * MIN_ANGULAR_RADIUS_RATIO && curR >= r * MIN_ANGULAR_RADIUS_RATIO) {
        const prevAngle = Math.atan2(prevY - m.fruitCenterY, prevX - m.fruitCenterX);
        const curAngle = Math.atan2(pt.y - m.fruitCenterY, pt.x - m.fruitCenterX);
        let dTheta = curAngle - prevAngle;
        if (dTheta > Math.PI) dTheta -= Math.PI * 2;
        else if (dTheta < -Math.PI) dTheta += Math.PI * 2;
        dTheta = clamp(dTheta, -0.35, 0.35);
        const totalAngle = SPIRAL_TURNS * Math.PI * 2;
        angularForwardPx = dTheta > 0 ? (dTheta / totalAngle) * totalSpiralArcLength : 0;
      }

      // (c) gentle magnetic pull-away assist when pulling the peel outward from the tear crease
      const toPtrX = pt.x - sample.x;
      const toPtrY = pt.y - sample.y;
      const toPtrDist = Math.hypot(toPtrX, toPtrY);
      let pullAwayPx = 0;
      if (toPtrDist > 8) {
        const pullDot = (dx * toPtrX + dy * toPtrY) / toPtrDist;
        if (pullDot > 0) {
          pullAwayPx = pullDot * 0.62;
        }
      }

      // (d) magnetic curve look-ahead assist around tight inner/outer bends
      let lookAheadPx = 0;
      if (stepDist > 0.5) {
        const lookAhead = evaluateSpiral(
          Math.min(1, curT + 0.015),
          m.fruitCenterX,
          m.fruitCenterY,
          r,
        );
        const distCur = Math.hypot(pt.x - sample.x, pt.y - sample.y);
        const distAhead = Math.hypot(pt.x - lookAhead.x, pt.y - lookAhead.y);
        if (distAhead < distCur && distAhead <= MAGNETIC_CAPTURE_RADIUS * 1.35) {
          lookAheadPx = (distCur - distAhead) * 0.9;
        }
      }

      let forwardPx = Math.max(tangentPx, angularForwardPx, pullAwayPx, lookAheadPx);

      if (forwardPx > 0.1) {
        // Final 8% magnetic pop-off acceleration once t >= 0.92
        if (curT >= POP_OFF_START_T) {
          const popBoost = 1 + ((curT - POP_OFF_START_T) / (1 - POP_OFF_START_T)) * 2.2;
          forwardPx *= popBoost;
        }

        // Normalize by smooth totalSpiralArcLength & clamp <= 0.032 per event (zero 23% jumps!)
        const dtParam = Math.min(MAX_PEEL_DT_PER_EVENT, forwardPx / totalSpiralArcLength);
        const nextT = Math.min(1, curT + dtParam);

        // Substep mask erasure for smooth continuous simplex-noise ragged edge (strictly > 0.008)
        if (nextT > MIN_VISIBLE_PEEL_SPAN) {
          const eraseFrom = Math.max(curT, 0);
          const substeps = Math.max(1, Math.ceil((nextT - eraseFrom) / 0.006));
          for (let s = 1; s <= substeps; s++) {
            const st = eraseFrom + ((nextT - eraseFrom) * s) / substeps;
            erasePeelStepOnOffscreen(st, m);
          }
        }

        peelTRef.current = nextT;
        lastForwardProgressMsRef.current = now;

        // Crisp subtle haptic selection tick every 6.5% of peel progress
        if (nextT - lastHapticTickTRef.current >= HAPTIC_TICK_STEP_T) {
          lastHapticTickTRef.current = nextT;
          maxBridge.hapticSelection();
        }

        const nextSample = evaluateSpiral(nextT, m.fruitCenterX, m.fruitCenterY, r);

        // Layer 4: visual citrus essential oil spray at > 240 px/s
        const emitted = oilPoolRef.current.tryEmitSpray(
          nextSample.x,
          nextSample.y,
          nextSample.tx,
          nextSample.ty,
          p.smoothedSpeed,
          now,
        );
        // Soft mist audio ONLY when speed > 380 px/s with >= 520ms cooldown (ZERO clicking!)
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

        // Update audio peel rip loop speed & gain (NEVER cut to 0 on a single slow frame)
        soundEngine.updatePeelLoop(p.smoothedSpeed);

        // Update HUD percentage only when integer changes
        const pct = Math.min(100, Math.round(nextT * 100));
        setPeelPercent((prev) => (prev !== pct ? pct : prev));

        syncSvgOverlay(m);

        // Smooth magnetic pop-off auto-finish once player pulls past 95.5% or reaches 99%
        if (nextT >= PEEL_COMPLETE_T) {
          finishPeelComplete(now);
        } else if (nextT >= POP_OFF_AUTO_SNAP_T) {
          popOffFinishingRef.current = true;
        }
      }
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = pointerRef.current;
    if (p.id !== e.pointerId) return;

    const mode = p.mode;
    const elapsedMs = performance.now() - p.downMs;
    const maxDist = p.maxMoveDist;

    p.id = null;
    p.mode = 'none';
    p.smoothedSpeed = 0;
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
        // Anti-frustration: quick tap (<220ms, <10px) triggers 260ms auto-snap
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

      if (
        !peelCompletedRef.current &&
        !popOffFinishingRef.current &&
        peelTRef.current < PEEL_COMPLETE_T
      ) {
        const peeledThisStroke = peelTRef.current - segmentStartTRef.current;
        // Convert live Verlet chain into a free-falling desk curl if player peeled > 0.035 span
        if (peeledThisStroke > PEEL_BREAK_MIN_SPAN) {
          maxBridge.hapticNotification('warning');
          soundEngine.playPeelBreak();

          const m = metricsRef.current;
          const broken = activeRibbonRef.current.detach(
            getDeskLayout(m),
            false,
            detachSlotCounterRef.current++,
          );
          if (broken) {
            detachedRibbonsRef.current.push(broken);
          }

          // NEVER reset t — player resumes cleanly from P(t) without any pre-touch rag
          segmentStartTRef.current = peelTRef.current;

          if (idealSpiralRef.current) {
            idealSpiralRef.current = false;
            setIdealSpiral(false);
          }
        }
      }
    }
  };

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
      {/* Keyframes for subtle SVG handle pulse, haptic ripples & stem hint */}
      <style>{`
        @keyframes mandaHandlePulse {
          0%, 100% { transform: scale(1); opacity: 0.95; }
          50% { transform: scale(1.09); opacity: 1; }
        }
        @keyframes mandaRippleExpand {
          0% { transform: scale(0.5); opacity: 0.65; }
          100% { transform: scale(2.4); opacity: 0; }
        }
        @keyframes mandaStemArrowBob {
          0%, 100% { transform: translateY(0px); opacity: 0.55; }
          50% { transform: translateY(-8px); opacity: 1; }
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
            {/* Spiral peel SVG icon matching Reference Screen 1 */}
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
                  СПИРАЛЬ: {peelPercent}%
                </span>

                {idealSpiral ? (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: '0.05em',
                      color: 'var(--max-cobalt)',
                      backgroundColor: 'rgba(36, 99, 235, 0.1)',
                      border: '1px solid rgba(36, 99, 235, 0.22)',
                      borderRadius: 999,
                      padding: '2px 8px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    ИДЕАЛЬНАЯ
                  </span>
                ) : (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      color: 'var(--ink-muted)',
                      backgroundColor: 'rgba(99, 96, 90, 0.1)',
                      borderRadius: 999,
                      padding: '2px 8px',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Продолжай — дочистим!
                  </span>
                )}
              </div>

              {/* Cobalt #2463EB progress bar */}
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
            {/* Phase 0 Immediate Zero-Delay Upward Pull Arrow & ДЁРГАЙ ↑ Cue */}
            {phase === 'IDLE_STEM' && showStemHint && (
              <g
                transform={`translate(${svgOverlay.stemHintX}, ${svgOverlay.stemHintY})`}
              >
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

            {/* Phase 1 Pulsing Cobalt #2463EB Drag Handle Ring at P(t) */}
            {phase === 'PEELING_SPIRAL' && peelPercent < 100 && (
              <g transform={`translate(${svgOverlay.handleX}, ${svgOverlay.handleY})`}>
                <g
                  style={{
                    animation: isPeelDragging
                      ? 'none'
                      : 'mandaHandlePulse 1.5s ease-in-out infinite',
                    transformOrigin: '0px 0px',
                  }}
                >
                  {/* Soft translucent inner disc */}
                  <circle
                    cx="0"
                    cy="0"
                    r={isPeelDragging ? 20 : 18}
                    fill="rgba(255, 255, 255, 0.62)"
                    stroke="#2463EB"
                    strokeWidth="2.4"
                  />
                  <circle
                    cx="0"
                    cy="0"
                    r={isPeelDragging ? 14 : 12.5}
                    fill="none"
                    stroke="rgba(255, 255, 255, 0.9)"
                    strokeWidth="1.5"
                  />
                  {/* Directional tangent chevron */}
                  <g transform={`rotate(${svgOverlay.handleAngleDeg})`}>
                    <path
                      d="M-3 -4.5L3 0L-3 4.5"
                      fill="none"
                      stroke="#2463EB"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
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

      {/* Bottom Editorial Title & Caption (matching Reference Screen 1) */}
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
          {phase === 'IDLE_STEM' ? 'ЧИСТИМ МАНДАРИН' : 'ПОТЯНИ И ЧИСТИ'}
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
            : 'Снимай кожуру одной лентой'}
        </p>
      </footer>
    </section>
  );
};

export default PhaseIdleAndPeel;
