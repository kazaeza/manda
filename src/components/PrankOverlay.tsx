import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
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

const HOLD_DURATION_MS = 450;

export const PrankOverlay: React.FC<PrankOverlayProps> = ({
  open,
  sessionId,
  onClose,
  onPrankSent,
}) => {
  const [holdProgress, setHoldProgress] = useState(0);
  const [squeezeScale, setSqueezeScale] = useState(1);
  const [spraying, setSpraying] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [brokenPeel, setBrokenPeel] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dropsRef = useRef<OilBurstDrop[]>([]);
  const rafRef = useRef<number | null>(null);
  const holdRafRef = useRef<number | null>(null);
  const holdStartRef = useRef<number | null>(null);
  const triggeredRef = useRef(false);
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStartDistRef = useRef<number | null>(null);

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

  // Reset state whenever opened/closed
  useEffect(() => {
    if (!open) {
      setHoldProgress(0);
      setSqueezeScale(1);
      setSpraying(false);
      setStatusNote(null);
      triggeredRef.current = false;
      activePointersRef.current.clear();
      pinchStartDistRef.current = null;
      dropsRef.current = [];
      if (holdRafRef.current !== null) {
        window.cancelAnimationFrame(holdRafRef.current);
        holdRafRef.current = null;
      }
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    }
  }, [open]);

  const stopHoldLoop = useCallback(() => {
    holdStartRef.current = null;
    if (holdRafRef.current !== null) {
      window.cancelAnimationFrame(holdRafRef.current);
      holdRafRef.current = null;
    }
    setHoldProgress(0);
    setSqueezeScale(1);
  }, []);

  const startDropletCanvasLoop = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);

    // Spawn 40 refractive translucent oil droplets from peel center
    const cx = w * 0.5;
    const cy = h * 0.45;
    const drops: OilBurstDrop[] = [];
    for (let i = 0; i < 40; i++) {
      const angle = (Math.PI * 2 * i) / 40 + (Math.random() - 0.5) * 0.35;
      const speed = 220 + Math.random() * 540;
      const stuck = i % 3 === 0 || i < 14;
      drops.push({
        x: cx + (Math.random() - 0.5) * 28,
        y: cy + (Math.random() - 0.5) * 24,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 90,
        radius: stuck ? 4.5 + Math.random() * 7.5 : 2.5 + Math.random() * 4.5,
        alpha: 0.92,
        stuck,
        life: 0,
        maxLife: stuck ? 2.4 + Math.random() * 0.6 : 0.75 + Math.random() * 0.35,
      });
    }
    dropsRef.current = drops;

    let lastTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      let aliveCount = 0;
      for (const drop of dropsRef.current) {
        drop.life += dt;
        if (drop.life >= drop.maxLife) continue;
        aliveCount += 1;

        if (drop.stuck && drop.life > 0.14) {
          // Stick to glass and slowly slide/evaporate
          drop.vx *= 0.82;
          drop.vy = Math.min(drop.vy * 0.82 + 12 * dt, 18);
        } else {
          drop.vy += 680 * dt;
          drop.vx *= 0.96;
        }
        drop.x += drop.vx * dt;
        drop.y += drop.vy * dt;

        const progress = drop.life / drop.maxLife;
        const opacity = drop.stuck
          ? (1 - Math.pow(progress, 1.8)) * 0.85
          : (1 - progress) * 0.9;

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
        grad.addColorStop(0, 'rgba(255, 248, 225, 0.95)');
        grad.addColorStop(0.55, 'rgba(255, 198, 92, 0.45)');
        grad.addColorStop(1, 'rgba(255, 130, 10, 0.68)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(drop.x, drop.y, drop.radius, 0, Math.PI * 2);
        ctx.fill();

        // Crisp rim + specular dot
        ctx.strokeStyle = 'rgba(255, 165, 38, 0.55)';
        ctx.lineWidth = 0.8;
        ctx.stroke();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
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

      if (aliveCount > 0) {
        rafRef.current = window.requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
      }
    };

    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
    }
    rafRef.current = window.requestAnimationFrame(tick);
  }, []);

  const triggerPrankSpray = useCallback(async () => {
    if (triggeredRef.current) return;
    triggeredRef.current = true;
    stopHoldLoop();
    setSpraying(true);
    setSqueezeScale(0.84);
    window.setTimeout(() => setSqueezeScale(1), 220);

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
  }, [onPrankSent, sessionId, startDropletCanvasLoop, stopHoldLoop]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    soundEngine.unlock();
    if (triggeredRef.current) return;

    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      // Switch to pinch tracking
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
        setSqueezeScale(1 - ratio * 0.14);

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
      setSqueezeScale(1 - pinchProgress * 0.16);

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
        animation: 'prankOverlayIn 220ms var(--ease-spring) both',
      }}
    >
      {/* Full-screen 2D Canvas for 40 refractive oil droplets */}
      <canvas
        ref={canvasRef}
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

      {/* Interactive Bent Peel + Radial Progress Ring */}
      <div
        className="touch-none"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        style={{
          position: 'relative',
          width: 260,
          height: 260,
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

        {/* Bent Peel Artwork */}
        <div
          style={{
            width: 196,
            height: 196,
            transform: `scale(${squeezeScale.toFixed(3)})`,
            transition: holdProgress > 0 ? 'none' : 'transform 220ms var(--ease-spring)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          {!brokenPeel ? (
            <img
              src={ASSET_URLS.peelBentPrank}
              alt="Согнутая мандариновая корочка"
              draggable={false}
              onError={() => setBrokenPeel(true)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                filter: 'drop-shadow(0 14px 24px rgba(24, 24, 27, 0.18))',
              }}
            />
          ) : (
            <svg width="176" height="176" viewBox="0 0 180 180" aria-hidden="true">
              <path
                d="M36 96C36 52 72 30 112 42C142 52 152 84 134 106C116 128 84 114 66 132C50 148 36 128 36 96Z"
                fill="#FF7417"
                stroke="#F5EFE4"
                strokeWidth="7"
              />
              <path
                d="M52 72C72 52 104 48 124 62"
                stroke="rgba(255,255,255,0.45)"
                strokeWidth="4"
                strokeLinecap="round"
                fill="none"
              />
            </svg>
          )}
        </div>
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
            transform: translateY(10px);
          }
          to {
            opacity: 1;
            transform: translateY(0);
          }
        }
      `}</style>
    </div>
  );
};

export default PrankOverlay;
