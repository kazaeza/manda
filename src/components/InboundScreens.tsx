import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
import type {
  GiftClaimResponse,
  InboundScreensProps,
  SeedRarity,
} from '../types/game';

interface LuckySeedReveal {
  rarity: Exclude<SeedRarity, 'none'>;
  label: string;
  bonusTickets: number;
  assetUrl: string;
  accent: string;
  bg: string;
  border: string;
}

function rollInboundLuckySeed(): LuckySeedReveal {
  const r = Math.random();
  if (r < 0.45) {
    return {
      rarity: 'common',
      label: 'Обычная косточка',
      bonusTickets: 0,
      assetUrl: ASSET_URLS.seedCommon,
      accent: '#785A3C',
      bg: 'rgba(120, 90, 60, 0.1)',
      border: 'rgba(120, 90, 60, 0.25)',
    };
  }
  if (r < 0.75) {
    return {
      rarity: 'silver',
      label: 'Серебряная косточка! +1 билет',
      bonusTickets: 1,
      assetUrl: ASSET_URLS.seedSilver,
      accent: '#475569',
      bg: 'rgba(148, 163, 184, 0.18)',
      border: 'rgba(100, 116, 139, 0.35)',
    };
  }
  if (r < 0.95) {
    return {
      rarity: 'gold',
      label: 'Золотая косточка! +2 билета ✨',
      bonusTickets: 2,
      assetUrl: ASSET_URLS.seedGold,
      accent: '#B45309',
      bg: 'rgba(255, 196, 61, 0.22)',
      border: 'rgba(245, 158, 11, 0.48)',
    };
  }
  return {
    rarity: 'legendary',
    label: 'ЛЕГЕНДАРНАЯ КОСТОЧКА! +5 билетов 🌟',
    bonusTickets: 5,
    assetUrl: ASSET_URLS.seedLegendary,
    accent: '#9A3412',
    bg: 'rgba(255, 138, 0, 0.22)',
    border: 'rgba(255, 107, 0, 0.5)',
  };
}

interface GlassDrop {
  x: number;
  y: number;
  r: number;
  wobble: number;
  alpha: number;
  wiped: boolean;
}

interface BiteJuiceDrop {
  id: number;
  dx: number;
  dy: number;
  size: number;
}

export const InboundScreens: React.FC<InboundScreensProps> = ({
  mode,
  code,
  onStartOwnMandarin,
  onPrankBack,
  onStatsUpdated,
}) => {
  // Slice mode state
  const [claiming, setClaiming] = useState(false);
  const [claimResult, setClaimResult] = useState<GiftClaimResponse | null>(null);
  const [sliceEatenAnim, setSliceEatenAnim] = useState(false);
  const [biteDrops, setBiteDrops] = useState<BiteJuiceDrop[]>([]);
  const [brokenSlice, setBrokenSlice] = useState(false);
  const [luckySeed, setLuckySeed] = useState<LuckySeedReveal | null>(null);
  const [brokenSeed, setBrokenSeed] = useState(false);

  // Prank mode state
  const [prankSplashed, setPrankSplashed] = useState(false);
  const [remainingDrops, setRemainingDrops] = useState(45);
  const [prankClaimReward, setPrankClaimReward] = useState<string | null>(null);
  const [brokenPrankPeel, setBrokenPrankPeel] = useState(false);
  const [brokenGloss, setBrokenGloss] = useState(false);

  const wipeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const glassDropsRef = useRef<GlassDrop[]>([]);
  const rafRef = useRef<number | null>(null);
  const wipingRef = useRef(false);
  const audioReplayedOnTouchRef = useRef(false);
  const claimedCodeRef = useRef<string | null>(null);

  // Reset slice state when code/mode changes
  useEffect(() => {
    setClaimResult(null);
    setSliceEatenAnim(false);
    setBiteDrops([]);
    setLuckySeed(null);
    setBrokenSeed(false);
    setPrankSplashed(false);
    setPrankClaimReward(null);
    audioReplayedOnTouchRef.current = false;
  }, [code, mode]);

  // Draw wipeable oil droplets on INBOUND_PRANK
  const renderWipeCanvas = useCallback(() => {
    const canvas = wipeCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    for (const d of glassDropsRef.current) {
      if (d.wiped || d.alpha <= 0.02) continue;

      ctx.save();
      ctx.globalAlpha = d.alpha;

      // Subtle elongated citrus oil lens
      ctx.translate(d.x, d.y);
      ctx.scale(1, d.wobble);

      const grad = ctx.createRadialGradient(
        -d.r * 0.25,
        -d.r * 0.28,
        d.r * 0.08,
        0,
        0,
        d.r,
      );
      grad.addColorStop(0, 'rgba(255, 252, 240, 0.92)');
      grad.addColorStop(0.55, 'rgba(255, 204, 102, 0.42)');
      grad.addColorStop(1, 'rgba(255, 132, 12, 0.62)');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, d.r, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = 'rgba(255, 162, 36, 0.48)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // White specular micro-highlight
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.beginPath();
      ctx.arc(-d.r * 0.32, -d.r * 0.32, Math.max(1.3, d.r * 0.24), 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    }
  }, []);

  // Trigger splash within 300ms of mounting INBOUND_PRANK
  useEffect(() => {
    if (mode !== 'INBOUND_PRANK') return;

    const splashTimer = window.setTimeout(() => {
      const canvas = wipeCanvasRef.current;
      const rect = canvas?.getBoundingClientRect();
      const w = rect?.width && rect.width > 0 ? rect.width : 360;
      const h = rect?.height && rect.height > 0 ? rect.height : 640;

      const drops: GlassDrop[] = Array.from({ length: 45 }, () => ({
        x: 24 + Math.random() * Math.max(40, w - 48),
        y: 28 + Math.random() * Math.max(60, h - 100),
        r: 7 + Math.random() * 14,
        wobble: 1 + Math.random() * 0.28,
        alpha: 0.72 + Math.random() * 0.24,
        wiped: false,
      }));
      glassDropsRef.current = drops;
      setRemainingDrops(drops.length);
      setPrankSplashed(true);
      renderWipeCanvas();

      maxBridge.hapticImpact('heavy');
      soundEngine.playOilSpray(1.0);
    }, 120);

    // Also claim inbound prank gift once if valid
    if (code && claimedCodeRef.current !== `p:${code}`) {
      claimedCodeRef.current = `p:${code}`;
      void apiClient
        .claimGift({ code, type: 'prank' })
        .then((res) => {
          if (res.ok) {
            onStatsUpdated(res.stats);
            setPrankClaimReward(res.reward || '+1 попытка');
          }
        })
        .catch(() => {
          // Ignore demo/network error on prank claim
        });
    }

    return () => {
      window.clearTimeout(splashTimer);
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [code, mode, onStatsUpdated, renderWipeCanvas]);

  const wipeAt = useCallback(
    (clientX: number, clientY: number) => {
      const canvas = wipeCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const px = clientX - rect.left;
      const py = clientY - rect.top;
      const wipeRadius = 40;

      let changed = false;
      let activeCount = 0;
      for (const drop of glassDropsRef.current) {
        if (drop.wiped) continue;
        const dist = Math.hypot(drop.x - px, drop.y - py);
        if (dist <= wipeRadius + drop.r * 0.5) {
          drop.wiped = true;
          changed = true;
        } else {
          activeCount += 1;
        }
      }

      if (changed) {
        setRemainingDrops(activeCount);
        maxBridge.hapticSelection();
        renderWipeCanvas();
      }
    },
    [renderWipeCanvas],
  );

  const handleSliceClaim = async () => {
    if (claiming || claimResult?.ok) return;
    soundEngine.unlock();
    setClaiming(true);

    try {
      const res = await apiClient.claimGift({ code, type: 'slice' });
      setClaimResult(res);

      if (res.ok) {
        const revealed = rollInboundLuckySeed();
        setLuckySeed(revealed);
        setSliceEatenAnim(true);
        maxBridge.hapticImpact('medium');
        soundEngine.playBiteJuicy();
        if (revealed.rarity === 'gold' || revealed.rarity === 'legendary') {
          soundEngine.playGlossDing();
        } else if (revealed.rarity === 'silver') {
          soundEngine.playTicketChime();
        }

        if (revealed.bonusTickets > 0) {
          const updated = await apiClient
            .awardBonusTickets(revealed.bonusTickets)
            .catch(() => null);
          onStatsUpdated(
            updated ?? {
              ...res.stats,
              ticketsTotal: res.stats.ticketsTotal + revealed.bonusTickets,
            },
          );
        } else {
          onStatsUpdated(res.stats);
        }

        setBiteDrops([
          { id: 1, dx: -44, dy: -22, size: 9 },
          { id: 2, dx: 48, dy: -16, size: 8 },
          { id: 3, dx: -26, dy: 34, size: 7 },
          { id: 4, dx: 32, dy: 38, size: 8 },
        ]);
      } else {
        maxBridge.hapticNotification('warning');
      }
    } finally {
      setClaiming(false);
    }
  };

  if (mode === 'INBOUND_SLICE') {
    const statusMessage =
      claimResult && !claimResult.ok
        ? claimResult.status === 'already_claimed'
          ? 'Эту дольку уже слопали!'
          : claimResult.status === 'self_claim_blocked'
            ? 'Свою дольку съесть нельзя — отправь ссылку другу!'
            : 'Долька не найдена или срок ссылки истёк'
        : null;

    return (
      <section
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '22px 20px 26px',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <div style={{ textAlign: 'center', maxWidth: 330 }}>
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
              marginBottom: 12,
            }}
          >
            УГОЩЕНИЕ В MAX
          </div>

          <h2
            style={{
              margin: 0,
              fontSize: 28,
              fontWeight: 800,
              lineHeight: 1.12,
              letterSpacing: '-0.02em',
              color: 'var(--ink-primary)',
            }}
          >
            Друг отломил тебе дольку
          </h2>
        </div>

        {/* Hero Juicy Slice */}
        <div
          style={{
            position: 'relative',
            width: 240,
            height: 240,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: '72%',
              width: 180,
              height: 48,
              transform: 'translate(-50%, -50%)',
              borderRadius: '50%',
              background:
                'radial-gradient(ellipse at center, rgba(24,24,27,0.14) 0%, rgba(24,24,27,0) 74%)',
            }}
          />

          <div
            style={{
              width: 204,
              height: 204,
              transform: sliceEatenAnim
                ? 'scale(0.45) translateY(30px) rotate(12deg)'
                : 'scale(1) rotate(-6deg)',
              opacity: sliceEatenAnim ? 0 : 1,
              transition: 'transform 340ms var(--ease-spring), opacity 280ms ease',
            }}
          >
            {!brokenSlice ? (
              <img
                src={ASSET_URLS.sliceRegular1}
                alt="Сочная мандариновая долька"
                draggable={false}
                onError={() => setBrokenSlice(true)}
                style={{
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  filter: 'drop-shadow(0 16px 26px rgba(24, 24, 27, 0.16))',
                }}
              />
            ) : (
              <svg width="204" height="204" viewBox="0 0 120 120" aria-hidden="true">
                <path
                  d="M18 70C20 34 52 16 94 28C105 32 108 44 102 58C91 88 58 104 28 92C20 88 16 79 18 70Z"
                  fill="#FF8C1A"
                  stroke="#F5EFE4"
                  strokeWidth="4"
                />
                <path
                  d="M30 66C32 43 56 30 86 38C80 65 56 82 32 77C28 76 28 71 30 66Z"
                  fill="#FF6B00"
                />
              </svg>
            )}
          </div>

          {sliceEatenAnim && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                gap: 8,
                animation: 'inboundRewardIn 360ms var(--ease-spring) both',
              }}
            >
              {luckySeed && (
                <div
                  style={{
                    width: 68,
                    height: 68,
                    borderRadius: '50%',
                    backgroundColor: '#FFFFFF',
                    border: `2px solid ${luckySeed.border}`,
                    boxShadow: '0 10px 24px rgba(24, 24, 27, 0.14)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 10,
                  }}
                >
                  {!brokenSeed ? (
                    <img
                      src={luckySeed.assetUrl}
                      alt={luckySeed.label}
                      draggable={false}
                      onError={() => setBrokenSeed(true)}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                      }}
                    />
                  ) : (
                    <svg width="36" height="36" viewBox="0 0 32 32" aria-hidden="true">
                      <path
                        d="M16 4C20 10 24 15.5 24 20.5C24 25 20.4 28 16 28C11.6 28 8 25 8 20.5C8 15.5 12 10 16 4Z"
                        fill={luckySeed.accent}
                      />
                    </svg>
                  )}
                </div>
              )}
              {luckySeed && (
                <div
                  style={{
                    padding: '6px 14px',
                    borderRadius: 999,
                    backgroundColor: luckySeed.bg,
                    border: `1px solid ${luckySeed.border}`,
                    color: luckySeed.accent,
                    fontSize: 13.5,
                    fontWeight: 800,
                  }}
                >
                  Внутри: {luckySeed.label}
                </div>
              )}
              <div
                style={{
                  padding: '8px 16px',
                  borderRadius: 999,
                  backgroundColor: 'rgba(31, 110, 67, 0.12)',
                  border: '1px solid rgba(31, 110, 67, 0.28)',
                  color: 'var(--leaf-green)',
                  fontSize: 14,
                  fontWeight: 800,
                }}
              >
                {claimResult?.reward || '+1 попытка и +1 билет'}
              </div>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--ink-muted)' }}>
                Хрум! Бонус начислен тебе и другу
              </div>
            </div>
          )}

          {biteDrops.map((d) => (
            <span
              key={d.id}
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: '50%',
                top: '50%',
                width: d.size,
                height: d.size,
                borderRadius: '50%',
                backgroundColor: '#FF6B00',
                animation: 'inboundBiteDrop 460ms ease-out forwards',
                ['--dx' as string]: `${d.dx}px`,
                ['--dy' as string]: `${d.dy}px`,
              }}
            />
          ))}
        </div>

        {/* Bottom CTAs */}
        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 10 }}>
          {statusMessage && (
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 16,
                backgroundColor: 'rgba(24, 24, 27, 0.06)',
                color: 'var(--ink-primary)',
                fontSize: 13,
                fontWeight: 600,
                textAlign: 'center',
              }}
            >
              {statusMessage}
            </div>
          )}

          {!claimResult?.ok && (
            <button
              type="button"
              disabled={claiming}
              onClick={() => void handleSliceClaim()}
              style={{
                width: '100%',
                height: 54,
                borderRadius: 999,
                backgroundColor: 'var(--citrus-primary)',
                color: '#FFFFFF',
                fontSize: 16,
                fontWeight: 800,
                letterSpacing: '0.02em',
                boxShadow: '0 10px 24px rgba(255, 107, 0, 0.28)',
              }}
            >
              {claiming ? 'СЛОПЫВАЕМ...' : 'СЛОПАТЬ!'}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              maxBridge.hapticImpact('light');
              onStartOwnMandarin();
            }}
            style={{
              width: '100%',
              height: 52,
              borderRadius: 999,
              backgroundColor: claimResult?.ok ? 'var(--citrus-primary)' : '#FFFFFF',
              border: claimResult?.ok ? 'none' : '1.5px solid #B6B0A4',
              color: claimResult?.ok ? '#FFFFFF' : 'var(--ink-primary)',
              fontSize: 15,
              fontWeight: 800,
              letterSpacing: '0.02em',
              boxShadow: claimResult?.ok
                ? '0 10px 24px rgba(255, 107, 0, 0.28)'
                : 'none',
            }}
          >
            ПОЧИСТИТЬ СВОЙ МАНДАРИН
          </button>
        </div>

        <style>{`
          @keyframes inboundRewardIn {
            from { opacity: 0; transform: scale(0.85); }
            to { opacity: 1; transform: scale(1); }
          }
          @keyframes inboundBiteDrop {
            0% { opacity: 1; transform: translate(-50%, -50%) scale(0.8); }
            100% { opacity: 0; transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) scale(1.2); }
          }
        `}</style>
      </section>
    );
  }

  // INBOUND_PRANK
  return (
    <section
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '22px 20px 26px',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Interactive Wipeable Oil Droplets Canvas */}
      <canvas
        ref={wipeCanvasRef}
        className="touch-none"
        onPointerDown={(e) => {
          soundEngine.unlock();
          if (!audioReplayedOnTouchRef.current && prankSplashed) {
            audioReplayedOnTouchRef.current = true;
            soundEngine.playOilSpray(0.45);
          }
          wipingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          wipeAt(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!wipingRef.current) return;
          wipeAt(e.clientX, e.clientY);
        }}
        onPointerUp={() => {
          wipingRef.current = false;
        }}
        onPointerCancel={() => {
          wipingRef.current = false;
        }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          zIndex: 25,
          cursor: remainingDrops > 0 ? 'pointer' : 'default',
          pointerEvents: remainingDrops > 0 ? 'auto' : 'none',
        }}
      />

      <div style={{ textAlign: 'center', maxWidth: 330, position: 'relative', zIndex: 10 }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '5px 12px',
            borderRadius: 999,
            backgroundColor: 'rgba(255, 107, 0, 0.14)',
            color: 'var(--citrus-signal)',
            fontSize: 12,
            fontWeight: 800,
            letterSpacing: '0.04em',
            marginBottom: 12,
          }}
        >
          ПРАНК ИЗ MAX
        </div>

        <h2
          style={{
            margin: 0,
            fontSize: 25,
            fontWeight: 800,
            lineHeight: 1.15,
            letterSpacing: '-0.02em',
            color: 'var(--ink-primary)',
          }}
        >
          Пшшш! Тебе передали запах Нового года (и чуть-чуть в глаз)
        </h2>

        {prankClaimReward && (
          <div
            style={{
              marginTop: 10,
              display: 'inline-block',
              padding: '4px 12px',
              borderRadius: 999,
              backgroundColor: 'rgba(31, 110, 67, 0.12)',
              color: 'var(--leaf-green)',
              fontSize: 12,
              fontWeight: 800,
            }}
          >
            Бонус за пранк: {prankClaimReward}
          </div>
        )}
      </div>

      {/* Center visual & wipe indicator */}
      <div
        style={{
          position: 'relative',
          zIndex: 10,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          pointerEvents: 'none',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: 176,
            height: 176,
            borderRadius: '50%',
            background:
              remainingDrops > 0
                ? 'radial-gradient(circle, rgba(255, 107, 0, 0.11) 0%, rgba(255, 107, 0, 0.03) 64%, rgba(255, 107, 0, 0) 74%)'
                : 'radial-gradient(circle, rgba(255, 184, 28, 0.18) 0%, rgba(255, 107, 0, 0.05) 62%, rgba(255, 107, 0, 0) 74%)',
            border: '1px dashed var(--ruler-line)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {remainingDrops > 0 ? (
            <>
              {/* Subtle crisp SVG mist spray arcs */}
              <svg
                width="176"
                height="176"
                viewBox="0 0 176 176"
                aria-hidden="true"
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              >
                <path
                  d="M44 48C56 34 74 28 92 29"
                  stroke="#FF6B00"
                  strokeWidth="1.6"
                  strokeDasharray="3 5"
                  strokeLinecap="round"
                  opacity="0.55"
                  fill="none"
                />
                <path
                  d="M116 34C132 42 142 56 146 74"
                  stroke="#F25C05"
                  strokeWidth="1.6"
                  strokeDasharray="2 5"
                  strokeLinecap="round"
                  opacity="0.48"
                  fill="none"
                />
                <circle cx="38" cy="64" r="3" fill="#FF8C1A" opacity="0.55" />
                <circle cx="136" cy="48" r="2.5" fill="#FF6B00" opacity="0.5" />
                <circle cx="144" cy="88" r="2" fill="#FFA336" opacity="0.5" />
              </svg>
              {!brokenPrankPeel ? (
                <img
                  src={ASSET_URLS.peelBentPrank}
                  alt="Согнутая мандариновая корочка"
                  draggable={false}
                  onError={() => setBrokenPrankPeel(true)}
                  style={{
                    width: 128,
                    height: 128,
                    objectFit: 'contain',
                    filter: 'drop-shadow(0 12px 18px rgba(24, 24, 27, 0.16))',
                  }}
                />
              ) : (
                <svg width="116" height="116" viewBox="0 0 180 180" aria-hidden="true">
                  <path
                    d="M36 96C36 52 72 30 112 42C142 52 152 84 134 106C116 128 84 114 66 132C50 148 36 128 36 96Z"
                    fill="#FF7417"
                    stroke="#F5EFE4"
                    strokeWidth="7"
                  />
                </svg>
              )}
            </>
          ) : (
            <>
              {/* Crisp orange/gold SVG sparkle rays */}
              <svg
                width="176"
                height="176"
                viewBox="0 0 176 176"
                aria-hidden="true"
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              >
                <g stroke="#F25C05" strokeWidth="1.8" strokeLinecap="round" opacity="0.72">
                  <line x1="88" y1="10" x2="88" y2="24" />
                  <line x1="142" y1="34" x2="132" y2="44" />
                  <line x1="164" y1="88" x2="150" y2="88" />
                  <line x1="34" y1="34" x2="44" y2="44" />
                  <line x1="12" y1="88" x2="26" y2="88" />
                </g>
                <path
                  d="M138 30L140.5 36.5L147 39L140.5 41.5L138 48L135.5 41.5L129 39L135.5 36.5Z"
                  fill="#FFB703"
                />
                <path
                  d="M34 44L36 49L41 51L36 53L34 58L32 53L27 51L32 49Z"
                  fill="#FF6B00"
                />
              </svg>
              {!brokenGloss ? (
                <img
                  src={ASSET_URLS.gloss100}
                  alt="Глянцевый мандарин"
                  draggable={false}
                  onError={() => setBrokenGloss(true)}
                  style={{
                    width: 142,
                    height: 142,
                    objectFit: 'contain',
                    filter: 'drop-shadow(0 12px 20px rgba(24, 24, 27, 0.14))',
                  }}
                />
              ) : (
                <svg width="116" height="116" viewBox="0 0 120 120" aria-hidden="true">
                  <circle cx="60" cy="60" r="44" fill="#FF7B1A" />
                  <path
                    d="M36 44C44 30 62 24 76 28"
                    stroke="rgba(255,255,255,0.65)"
                    strokeWidth="4"
                    strokeLinecap="round"
                    fill="none"
                  />
                </svg>
              )}
            </>
          )}
        </div>

        <div
          className="tabular-nums"
          style={{
            fontSize: 13,
            fontWeight: 700,
            color: remainingDrops > 0 ? 'var(--ink-muted)' : 'var(--leaf-green)',
          }}
        >
          {remainingDrops > 0
            ? `Протри экран пальцем · капель: ${remainingDrops}`
            : 'Стекло чистое! Пахнет мандаринами'}
        </div>
      </div>

      {/* Bottom Buttons sitting above wipe canvas so always clickable */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          position: 'relative',
          zIndex: 30,
        }}
      >
        <button
          type="button"
          onClick={() => {
            soundEngine.unlock();
            maxBridge.hapticImpact('light');
            onPrankBack();
          }}
          style={{
            width: '100%',
            height: 54,
            borderRadius: 999,
            backgroundColor: 'var(--citrus-primary)',
            color: '#FFFFFF',
            fontSize: 16,
            fontWeight: 800,
            letterSpacing: '0.02em',
            boxShadow: '0 10px 24px rgba(255, 107, 0, 0.28)',
          }}
        >
          ПШИКНУТЬ В ОТВЕТ
        </button>

        <button
          type="button"
          onClick={() => {
            soundEngine.unlock();
            maxBridge.hapticImpact('light');
            onStartOwnMandarin();
          }}
          style={{
            width: '100%',
            height: 52,
            borderRadius: 999,
            backgroundColor: '#FFFFFF',
            border: '1.5px solid #B6B0A4',
            color: 'var(--ink-primary)',
            fontSize: 15,
            fontWeight: 800,
            letterSpacing: '0.02em',
          }}
        >
          ПОЧИСТИТЬ СВОЙ МАНДАРИН
        </button>
      </div>
    </section>
  );
};

export default InboundScreens;
