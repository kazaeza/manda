import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
import type { PhaseShareSlicesProps } from '../types/game';
import { generateAndDownloadStoryCard } from '../utils/storyCardGenerator';

const SLICE_SPRITES = [
  ASSET_URLS.sliceRegular1,
  ASSET_URLS.sliceRegular2,
  ASSET_URLS.sliceRegular3,
] as const;

interface SliceSlot {
  id: number;
  status: 'active' | 'eating' | 'sharing' | 'gone';
  spriteIdx: number;
}

interface Droplet {
  id: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  size: number;
}

const AVATAR_PRESETS = [
  { hair: '#6E5A4F', shirt: '#A89F91', skin: '#E5DDD3', style: 'bun' },
  { hair: '#9D9489', shirt: '#B5AB9D', skin: '#E6DFD6', style: 'short' },
  { hair: '#3B3632', shirt: '#8E8477', skin: '#DDD5CA', style: 'bob' },
  { hair: '#2E2A27', shirt: '#6E665C', skin: '#DDD5CA', style: 'beard' },
] as const;

export const PhaseShareSlices: React.FC<PhaseShareSlicesProps> = ({
  result,
  stats,
  userName,
  onStatsUpdated,
  onOpenPrank,
  onPeelAnother,
}) => {
  const [slices, setSlices] = useState<SliceSlot[]>(() =>
    Array.from({ length: 10 }, (_, idx) => ({
      id: idx,
      status: idx < result.slicesLeft ? 'active' : 'gone',
      spriteIdx: idx % SLICE_SPRITES.length,
    })),
  );
  const [entered, setEntered] = useState(false);
  const [morphDone, setMorphDone] = useState(false);
  const [sharedAvatars, setSharedAvatars] = useState<number[]>([]);
  const [eatenInSession, setEatenInSession] = useState(0);
  const [droplets, setDroplets] = useState<Droplet[]>([]);
  const [busyShare, setBusyShare] = useState(false);
  const [savingCard, setSavingCard] = useState(false);
  const [cardSavedHint, setCardSavedHint] = useState(false);
  const [brokenAssets, setBrokenAssets] = useState<Record<string, boolean>>({});
  const [dragState, setDragState] = useState<{
    id: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
  } | null>(null);

  const timersRef = useRef<number[]>([]);
  const dropletSeqRef = useRef(0);
  const pendingGiftRef = useRef<{ link: string } | null>(null);

  useEffect(() => {
    let raf2: number | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => {
        setEntered(true);
      });
    });
    const doneTimer = window.setTimeout(() => {
      setMorphDone(true);
    }, 760);

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2 !== null) {
        window.cancelAnimationFrame(raf2);
      }
      window.clearTimeout(doneTimer);
      for (const t of timersRef.current) {
        window.clearTimeout(t);
      }
      timersRef.current = [];
    };
  }, []);

  const activeSlices = slices.filter((s) => s.status === 'active');
  const slicesLeft = activeSlices.length;

  const markBroken = (key: string) => {
    setBrokenAssets((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const spawnJuiceDroplets = useCallback((cx: number, cy: number) => {
    const burst: Droplet[] = [
      { id: ++dropletSeqRef.current, x: cx, y: cy, dx: -34, dy: 28, size: 8 },
      { id: ++dropletSeqRef.current, x: cx, y: cy, dx: -14, dy: 44, size: 6 },
      { id: ++dropletSeqRef.current, x: cx, y: cy, dx: 18, dy: 40, size: 7 },
      { id: ++dropletSeqRef.current, x: cx, y: cy, dx: 38, dy: 24, size: 6 },
    ];
    setDroplets((prev) => [...prev, ...burst]);
    const t = window.setTimeout(() => {
      const ids = new Set(burst.map((b) => b.id));
      setDroplets((prev) => prev.filter((d) => !ids.has(d.id)));
    }, 520);
    timersRef.current.push(t);
  }, []);

  const handleEatSlice = useCallback(
    async (sliceId: number, stageX: number, stageY: number) => {
      setSlices((prev) =>
        prev.map((s) => (s.id === sliceId ? { ...s, status: 'eating' } : s)),
      );
      maxBridge.hapticImpact('light');
      soundEngine.playBiteJuicy();
      spawnJuiceDroplets(stageX, stageY);
      setEatenInSession((c) => c + 1);

      const t = window.setTimeout(() => {
        setSlices((prev) =>
          prev.map((s) => (s.id === sliceId ? { ...s, status: 'gone' } : s)),
        );
      }, 360);
      timersRef.current.push(t);

      try {
        const res = await apiClient.recordEatSlice(result.sessionId);
        onStatsUpdated(res.stats);
      } catch {
        // Keep smooth local state if offline
      }
    },
    [onStatsUpdated, result.sessionId, spawnJuiceDroplets],
  );

  const handleShareSlice = useCallback(
    async (preferredSliceId?: number) => {
      if (busyShare) return;
      const target =
        preferredSliceId !== undefined
          ? slices.find((s) => s.id === preferredSliceId && s.status === 'active')
          : activeSlices[activeSlices.length - 1];
      if (!target) return;

      setBusyShare(true);
      try {
        let link = pendingGiftRef.current?.link;
        if (!link) {
          const gift = await apiClient.createGift({
            sessionId: result.sessionId,
            type: 'slice',
          });
          link = maxBridge.isInsideMax() ? gift.deepLink : gift.webShareLink;
          pendingGiftRef.current = { link };
        }
        const shareStatus = await maxBridge.shareMaxContent({
          text: 'Отломил тебе сочную дольку мандарина 🍊 Успей слопать!',
          link,
        });

        if (shareStatus === 'shared') {
          pendingGiftRef.current = null;
          maxBridge.hapticNotification('success');
          setSlices((prev) =>
            prev.map((s) => (s.id === target.id ? { ...s, status: 'sharing' } : s)),
          );
          setSharedAvatars((prev) => [...prev, prev.length]);

          const t = window.setTimeout(() => {
            setSlices((prev) =>
              prev.map((s) => (s.id === target.id ? { ...s, status: 'gone' } : s)),
            );
          }, 380);
          timersRef.current.push(t);
        }

        const latestStats = await apiClient.getStats().catch(() => null);
        if (latestStats) {
          onStatsUpdated(latestStats);
        }
      } catch {
        // Ignore transient share errors
      } finally {
        setBusyShare(false);
      }
    },
    [activeSlices, busyShare, onStatsUpdated, result.sessionId, slices],
  );

  const handleSaveCard = async () => {
    if (savingCard) return;
    setSavingCard(true);
    try {
      maxBridge.hapticImpact('light');
      await generateAndDownloadStoryCard({ result, stats, userName });
      setCardSavedHint(true);
      const t = window.setTimeout(() => setCardSavedHint(false), 2400);
      timersRef.current.push(t);
    } finally {
      setSavingCard(false);
    }
  };

  // Layout remaining active/animating slices along a tactile horseshoe ring matching Reference Screen 5
  const visibleSlices = slices.filter((s) => s.status !== 'gone');

  return (
    <section
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '14px 20px 22px',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Top Headline + Shared Friend Avatars */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 12,
          opacity: entered ? 1 : 0,
          transform: entered ? 'translateY(0)' : 'translateY(-14px)',
          transition: 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 280ms ease',
        }}
      >
        <h2
          className="tabular-nums"
          style={{
            margin: 0,
            fontSize: 30,
            fontWeight: 800,
            letterSpacing: '-0.02em',
            color: 'var(--ink-primary)',
            textAlign: 'center',
          }}
        >
          {slicesLeft > 0 ? `ОСТАЛОСЬ ${slicesLeft} ИЗ 10` : 'ЯЩИК МАНДАРИНОВ'}
        </h2>

        {/* Friend Avatars Row */}
        <div
          style={{
            minHeight: 54,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            flexWrap: 'wrap',
          }}
        >
          {sharedAvatars.length > 0 ? (
            sharedAvatars.slice(-6).map((avatarIdx, idx) => (
              <FriendAvatarBadge key={`${avatarIdx}-${idx}`} variant={avatarIdx} />
            ))
          ) : (
            <div
              style={{
                fontSize: 13,
                color: 'var(--ink-muted)',
                fontWeight: 500,
                textAlign: 'center',
              }}
            >
              {slicesLeft > 0
                ? 'Тапни дольку — съешь сам · Свайп вверх — угости в MAX'
                : 'Все 10 долек розданы и съедены!'}
            </div>
          )}
        </div>
      </div>

      {/* Center Interactive Horseshoe Ring OR Crate Celebration */}
      <div
        className="touch-none"
        style={{
          position: 'relative',
          width: 310,
          height: 270,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {slicesLeft > 0 || visibleSlices.length > 0 ? (
          <>
            {/* Soft surface shadow under horseshoe */}
            <div
              style={{
                position: 'absolute',
                left: '50%',
                top: '56%',
                width: 240,
                height: 150,
                transform: 'translate(-50%, -50%)',
                borderRadius: '50%',
                background:
                  'radial-gradient(ellipse at center, rgba(24,24,27,0.12) 0%, rgba(24,24,27,0.03) 56%, rgba(24,24,27,0) 76%)',
                pointerEvents: 'none',
              }}
            />

            {slices.map((slice, index) => {
              if (slice.status === 'gone') return null;

              // Horseshoe arc from 135° (bottom-left) clockwise over top to 45° (bottom-right),
              // with front-most active slice resting slightly forward
              const total = 10;
              const startDeg = 142;
              const endDeg = 398;
              const t = index / (total - 1);
              const angleDeg = startDeg + t * (endDeg - startDeg);
              const angleRad = (angleDeg * Math.PI) / 180;
              const isFrontShowcase = index === activeSlices[activeSlices.length - 1]?.id;

              const rx = isFrontShowcase ? 42 : 94;
              const ry = isFrontShowcase ? 66 : 74;
              const baseX = Math.cos(angleRad) * rx + (isFrontShowcase ? 14 : 0);
              const baseY = Math.sin(angleRad) * ry + (isFrontShowcase ? 18 : -8);

              const isDraggingThis = dragState?.id === slice.id;
              const dragDx = isDraggingThis ? dragState.dx : 0;
              const dragDy = isDraggingThis ? dragState.dy : 0;

              // Phase 3 radial flower ring coordinates for seamless Phase 3 -> Phase 4 morph
              const flowerAngleDeg = index * 36 - 90;
              const flowerAngleRad = (flowerAngleDeg * Math.PI) / 180;
              const flowerX = Math.cos(flowerAngleRad) * 44;
              const flowerY = Math.sin(flowerAngleRad) * 44 * 0.82;
              const flowerRot = index * 36;

              let animTransform = !entered
                ? `translate(${flowerX.toFixed(1)}px, ${flowerY.toFixed(1)}px) rotate(${flowerRot}deg) scale(0.94)`
                : `translate(${(baseX + dragDx).toFixed(1)}px, ${(baseY + dragDy).toFixed(1)}px) rotate(${(angleDeg + 90) * 0.35}deg) scale(${isFrontShowcase ? 1.06 : 0.94})`;
              let animOpacity = 1;

              if (slice.status === 'eating') {
                animTransform = `translate(${baseX.toFixed(1)}px, ${(baseY + 135).toFixed(1)}px) rotate(14deg) scale(0.55)`;
                animOpacity = 0;
              } else if (slice.status === 'sharing') {
                animTransform = `translate(${baseX.toFixed(1)}px, ${(baseY - 190).toFixed(1)}px) rotate(-12deg) scale(0.72)`;
                animOpacity = 0;
              }

              const spriteSrc = SLICE_SPRITES[slice.spriteIdx];
              const isBroken = brokenAssets[spriteSrc];
              const sliceTransition = isDraggingThis
                ? 'none'
                : !morphDone
                  ? `transform 520ms cubic-bezier(0.22, 1, 0.36, 1) ${index * 18}ms, opacity 300ms ease`
                  : 'transform 360ms var(--ease-spring), opacity 300ms ease';

              return (
                <div
                  key={slice.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Долька ${index + 1}: нажми, чтобы съесть, или потяни вверх, чтобы угостить`}
                  onPointerDown={(e) => {
                    if (slice.status !== 'active' || busyShare) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDragState({
                      id: slice.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      dx: 0,
                      dy: 0,
                    });
                  }}
                  onPointerMove={(e) => {
                    if (!dragState || dragState.id !== slice.id) return;
                    const dx = e.clientX - dragState.startX;
                    const dy = e.clientY - dragState.startY;
                    setDragState({
                      ...dragState,
                      dx: Math.max(-44, Math.min(44, dx)),
                      dy: Math.max(-110, Math.min(36, dy)),
                    });
                  }}
                  onPointerUp={(e) => {
                    if (!dragState || dragState.id !== slice.id) return;
                    const dy = e.clientY - dragState.startY;
                    const dx = e.clientX - dragState.startX;
                    setDragState(null);

                    if (dy < -36) {
                      void handleShareSlice(slice.id);
                    } else if (Math.hypot(dx, dy) < 22) {
                      void handleEatSlice(slice.id, 155 + baseX, 135 + baseY);
                    }
                  }}
                  onPointerCancel={() => {
                    if (dragState?.id === slice.id) {
                      setDragState(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      void handleEatSlice(slice.id, 155 + baseX, 135 + baseY);
                    }
                  }}
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: 96,
                    height: 96,
                    marginLeft: -48,
                    marginTop: -48,
                    transform: animTransform,
                    opacity: animOpacity,
                    transition: sliceTransition,
                    zIndex: isDraggingThis ? 40 : isFrontShowcase ? 30 : Math.round(12 + Math.sin(angleRad) * 8),
                    cursor: 'grab',
                    touchAction: 'none',
                  }}
                >
                  {!isBroken ? (
                    <img
                      src={spriteSrc}
                      alt=""
                      draggable={false}
                      onError={() => markBroken(spriteSrc)}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                        filter: 'drop-shadow(0 8px 14px rgba(24, 24, 27, 0.16))',
                        pointerEvents: 'none',
                      }}
                    />
                  ) : (
                    <FallbackSegmentSvg index={slice.spriteIdx} />
                  )}
                </div>
              );
            })}

            {/* Juicy droplets burst on bite */}
            {droplets.map((d) => (
              <span
                key={d.id}
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  left: d.x,
                  top: d.y,
                  width: d.size,
                  height: d.size,
                  borderRadius: '50%',
                  background: 'radial-gradient(circle at 35% 35%, #FFD166, #FF6B00)',
                  boxShadow: '0 1px 4px rgba(255, 107, 0, 0.45)',
                  pointerEvents: 'none',
                  zIndex: 45,
                  animation: 'dropletPop 480ms ease-out forwards',
                  ['--dx' as string]: `${d.dx}px`,
                  ['--dy' as string]: `${d.dy}px`,
                }}
              />
            ))}
          </>
        ) : (
          /* All 10 slices distributed: ЯЩИК МАНДАРИНОВ bonus celebration */
          <div
            style={{
              width: '100%',
              padding: '24px 20px',
              borderRadius: 26,
              backgroundColor: '#FFFFFF',
              border: '1px solid var(--ruler-line)',
              boxShadow: '0 14px 36px rgba(24, 24, 27, 0.08)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 10,
              animation: 'crateBounce 420ms var(--ease-spring) both',
            }}
          >
            <div
              style={{
                width: 72,
                height: 72,
                borderRadius: 22,
                backgroundColor: 'rgba(255, 107, 0, 0.1)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 8,
              }}
            >
              {!brokenAssets[ASSET_URLS.gloss100] ? (
                <img
                  src={ASSET_URLS.gloss100}
                  alt="Глянцевый мандарин"
                  draggable={false}
                  onError={() => markBroken(ASSET_URLS.gloss100)}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    filter: 'drop-shadow(0 6px 10px rgba(255, 107, 0, 0.24))',
                  }}
                />
              ) : (
                <FallbackSegmentSvg index={0} />
              )}
            </div>
            <div
              style={{
                fontSize: 12,
                fontWeight: 800,
                letterSpacing: '0.06em',
                color: 'var(--leaf-green)',
                textTransform: 'uppercase',
              }}
            >
              +1 бонусная попытка
            </div>
            <div
              style={{
                fontSize: 20,
                fontWeight: 800,
                color: 'var(--ink-primary)',
                lineHeight: 1.15,
              }}
            >
              Ящик открыт!
            </div>
            <div style={{ fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.4 }}>
              Отправлено друзьям: {sharedAvatars.length} · Съедено тобой: {eatenInSession}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Action Stack */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 10,
          opacity: entered ? 1 : 0,
          transform: entered ? 'translateY(0)' : 'translateY(20px)',
          transition: 'transform 360ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease',
        }}
      >
        {slicesLeft > 0 ? (
          <button
            type="button"
            disabled={busyShare}
            onClick={() => void handleShareSlice()}
            style={{
              width: '100%',
              height: 54,
              borderRadius: 999,
              backgroundColor: 'var(--max-cobalt)',
              color: '#FFFFFF',
              fontSize: 16,
              fontWeight: 800,
              letterSpacing: '0.02em',
              boxShadow: '0 10px 24px rgba(36, 99, 235, 0.24)',
              transition: 'transform 120ms ease, opacity 150ms ease',
            }}
          >
            {busyShare ? 'ГОТОВИМ ДОЛЬКУ...' : 'УГОСТИТЬ В MAX'}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              maxBridge.hapticImpact('medium');
              onPeelAnother();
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
            ПОЧИСТИТЬ ЕЩЁ
          </button>
        )}

        {/* Secondary Outlined Pill Button: ПШИКНУТЬ КОРОЧКОЙ */}
        <button
          type="button"
          onClick={() => {
            maxBridge.hapticImpact('light');
            onOpenPrank();
          }}
          style={{
            width: '100%',
            height: 52,
            borderRadius: 999,
            backgroundColor: 'rgba(255, 255, 255, 0.72)',
            border: '1.5px solid #B6B0A4',
            color: 'var(--ink-primary)',
            fontSize: 15,
            fontWeight: 800,
            letterSpacing: '0.02em',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
          }}
        >
          <CurvedPeelIcon />
          <span>ПШИКНУТЬ КОРОЧКОЙ</span>
        </button>

        {/* Quiet Tertiary Action: СОХРАНИТЬ КАРТОЧКУ 9:16 */}
        <button
          type="button"
          disabled={savingCard}
          onClick={() => void handleSaveCard()}
          style={{
            marginTop: 2,
            padding: '6px 14px',
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: '0.04em',
            color: cardSavedHint ? 'var(--leaf-green)' : 'var(--ink-muted)',
          }}
        >
          {savingCard
            ? 'СОБИРАЕМ КАРТОЧКУ...'
            : cardSavedHint
              ? '✓ КАРТОЧКА 9:16 СОХРАНЕНА'
              : 'СОХРАНИТЬ КАРТОЧКУ 9:16'}
        </button>
      </div>

      <style>{`
        @keyframes dropletPop {
          0% {
            opacity: 1;
            transform: translate(-50%, -50%) scale(0.7);
          }
          100% {
            opacity: 0;
            transform: translate(calc(-50% + var(--dx)), calc(-50% + var(--dy))) scale(1.15);
          }
        }
        @keyframes crateBounce {
          from {
            opacity: 0;
            transform: scale(0.92) translateY(8px);
          }
          to {
            opacity: 1;
            transform: scale(1) translateY(0);
          }
        }
        @keyframes avatarPop {
          from {
            opacity: 0;
            transform: scale(0.65);
          }
          to {
            opacity: 1;
            transform: scale(1);
          }
        }
      `}</style>
    </section>
  );
};

const FriendAvatarBadge: React.FC<{ variant: number }> = ({ variant }) => {
  const preset = AVATAR_PRESETS[variant % AVATAR_PRESETS.length];
  return (
    <div
      style={{
        position: 'relative',
        width: 48,
        height: 48,
        animation: 'avatarPop 320ms var(--ease-spring) both',
      }}
    >
      <div
        style={{
          width: 46,
          height: 46,
          borderRadius: '50%',
          backgroundColor: '#ECE6DA',
          border: '1.5px solid rgba(255, 255, 255, 0.9)',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <svg width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">
          <path d="M9 46c1.5-8 7-12 14-12s12.5 4 14 12H9z" fill={preset.shirt} />
          {preset.style === 'bun' && <circle cx="23" cy="11" r="4.5" fill={preset.hair} />}
          {preset.style === 'bob' && (
            <path d="M13 22c0-7 4-11 10-11s10 4 10 11v7H13v-7z" fill={preset.hair} />
          )}
          <circle cx="23" cy="20" r="7.5" fill={preset.skin} />
          {preset.style === 'short' && (
            <path d="M15.5 18c.5-5 4-7 7.5-7s7 2 7.5 7c-2-2-4.5-2.5-7.5-2.5S17.5 16 15.5 18z" fill={preset.hair} />
          )}
          {preset.style === 'beard' && (
            <>
              <path d="M15.5 18c.5-5 4-7 7.5-7s7 2 7.5 7c-2-2-4.5-2.5-7.5-2.5S17.5 16 15.5 18z" fill={preset.hair} />
              <path d="M16.5 21c1 4.5 3.5 6.5 6.5 6.5s5.5-2 6.5-6.5c-2 1.2-4 1.6-6.5 1.6s-4.5-.4-6.5-1.6z" fill={preset.hair} />
            </>
          )}
          {preset.style === 'bun' && (
            <path d="M15.5 18.5c1-4.5 4-6.5 7.5-6.5s6.5 2 7.5 6.5c-2.5-1.5-5-2-7.5-2s-5 .5-7.5 2z" fill={preset.hair} />
          )}
        </svg>
      </div>
      {/* Tiny orange slice badge */}
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        aria-hidden="true"
        style={{
          position: 'absolute',
          right: -1,
          bottom: -1,
          filter: 'drop-shadow(0 1px 2px rgba(24,24,27,0.22))',
        }}
      >
        <circle cx="12" cy="12" r="10.5" fill="#FF6B00" stroke="#FAF6EE" strokeWidth="2" />
        <path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9" stroke="#FFE7C7" strokeWidth="1.2" opacity="0.85" />
      </svg>
    </div>
  );
};

const CurvedPeelIcon: React.FC = () => (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M8.5 4.5C13 4.5 17 7.2 15.5 10.2C14 13.2 8 12.2 8.2 15.6C8.4 18.2 13 19.8 16.8 18.8"
      stroke="#FF6B00"
      strokeWidth="3.6"
      strokeLinecap="round"
    />
    <path
      d="M9.4 5.2C13 5.2 15.8 7.4 14.5 9.8C13.2 12.2 8.2 11.8 8.6 15.4"
      stroke="#F5EFE4"
      strokeWidth="1.3"
      strokeLinecap="round"
    />
  </svg>
);

const FallbackSegmentSvg: React.FC<{ index: number }> = ({ index }) => (
  <svg width="100%" height="100%" viewBox="0 0 100 100" aria-hidden="true">
    <path
      d="M14 58C17 28 43 14 78 24C88 27 91 37 86 49C77 73 50 86 25 76C17 73 13 66 14 58Z"
      fill={index % 2 === 0 ? '#FFA133' : '#FF8619'}
      stroke="#F5EFE4"
      strokeWidth="3.2"
    />
    <path
      d="M24 55C26 36 46 24 72 31C67 54 47 68 27 64C23 63 23 59 24 55Z"
      fill="#FF6B00"
      opacity="0.88"
    />
    <path
      d="M34 37C46 30 58 29 68 32"
      stroke="rgba(255,255,255,0.68)"
      strokeWidth="2.5"
      strokeLinecap="round"
      fill="none"
    />
  </svg>
);

export default PhaseShareSlices;
