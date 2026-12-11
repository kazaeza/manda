import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
import type {
  PhaseShareSlicesProps,
  SeedHaul,
  SeedRarity,
} from '../types/game';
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

interface PoppingSeed {
  id: number;
  rarity: Exclude<SeedRarity, 'none'>;
  startX: number;
  startY: number;
  tickets: number;
}

interface RevealBanner {
  id: number;
  rarity: SeedRarity;
  label: string;
  tickets: number;
}

interface SeedMeta {
  rarity: Exclude<SeedRarity, 'none'>;
  shortLabel: string;
  revealText: string;
  tickets: number;
  assetUrl: string;
  accent: string;
  bg: string;
  border: string;
  glow: string;
}

const SEED_META: Record<Exclude<SeedRarity, 'none'>, SeedMeta> = {
  common: {
    rarity: 'common',
    shortLabel: 'Обычная',
    revealText: 'Обычная косточка',
    tickets: 0,
    assetUrl: ASSET_URLS.seedCommon,
    accent: '#785A3C',
    bg: 'rgba(120, 90, 60, 0.08)',
    border: 'rgba(120, 90, 60, 0.22)',
    glow: 'rgba(120, 90, 60, 0.2)',
  },
  silver: {
    rarity: 'silver',
    shortLabel: 'Серебр. +1',
    revealText: 'Серебряная косточка! +1 билет',
    tickets: 1,
    assetUrl: ASSET_URLS.seedSilver,
    accent: '#475569',
    bg: 'rgba(148, 163, 184, 0.16)',
    border: 'rgba(100, 116, 139, 0.34)',
    glow: 'rgba(148, 163, 184, 0.5)',
  },
  gold: {
    rarity: 'gold',
    shortLabel: 'Золотая +2',
    revealText: 'Золотая косточка! +2 билета ✨',
    tickets: 2,
    assetUrl: ASSET_URLS.seedGold,
    accent: '#B45309',
    bg: 'rgba(255, 196, 61, 0.2)',
    border: 'rgba(245, 158, 11, 0.48)',
    glow: 'rgba(255, 196, 61, 0.65)',
  },
  legendary: {
    rarity: 'legendary',
    shortLabel: 'Легенд. +5',
    revealText: 'ЛЕГЕНДАРНАЯ КОСТОЧКА! +5 билетов 🌟',
    tickets: 5,
    assetUrl: ASSET_URLS.seedLegendary,
    accent: '#9A3412',
    bg: 'linear-gradient(135deg, rgba(255, 224, 130, 0.34), rgba(255, 107, 0, 0.2))',
    border: 'rgba(255, 107, 0, 0.55)',
    glow: 'rgba(255, 138, 0, 0.78)',
  },
};

const SEED_ORDER: readonly Exclude<SeedRarity, 'none'>[] = [
  'common',
  'silver',
  'gold',
  'legendary',
];

function rollSeedRarity(
  eatNumber: number,
  guaranteedGoldSlice: number | null,
  alreadyHitGoldOrBetter: boolean,
): SeedRarity {
  if (
    guaranteedGoldSlice !== null &&
    !alreadyHitGoldOrBetter &&
    eatNumber === guaranteedGoldSlice
  ) {
    return 'gold';
  }
  const r = Math.random();
  if (r < 0.28) return 'none'; // 28%
  if (r < 0.76) return 'common'; // 48%
  if (r < 0.9) return 'silver'; // 14%
  if (r < 0.98) return 'gold'; // 8%
  return 'legendary'; // 2%
}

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
      status: idx < Math.max(1, result.slicesLeft) ? 'active' : 'gone',
      spriteIdx: idx % SLICE_SPRITES.length,
    })),
  );
  const [entered, setEntered] = useState(false);
  const [seedHaul, setSeedHaul] = useState<SeedHaul>({
    common: 0,
    silver: 0,
    gold: 0,
    legendary: 0,
  });
  const [ticketsFromFruit, setTicketsFromFruit] = useState<number>(
    () => (result.idealSpiral ? 1 : 0) + (result.perfection100 ? 1 : 0),
  );
  const [eatenCount, setEatenCount] = useState(0);
  const [lastSliceOutcome, setLastSliceOutcome] = useState<
    'none' | 'shared' | 'eaten'
  >('none');
  const [showSummary, setShowSummary] = useState(false);
  const [droplets, setDroplets] = useState<Droplet[]>([]);
  const [poppingSeeds, setPoppingSeeds] = useState<PoppingSeed[]>([]);
  const [banner, setBanner] = useState<RevealBanner | null>(null);
  const [pulsingRarity, setPulsingRarity] = useState<
    Exclude<SeedRarity, 'none'> | null
  >(null);
  const [festiveFlash, setFestiveFlash] = useState<'gold' | 'legendary' | null>(
    null,
  );
  const [busyShare, setBusyShare] = useState(false);
  const [savingCard, setSavingCard] = useState(false);
  const [cardSavedHint, setCardSavedHint] = useState(false);
  const [brokenAssets, setBrokenAssets] = useState<Record<string, boolean>>({});

  // Day-1 guaranteed gold seed discovery on slice #3..#8
  const guaranteedGoldSliceRef = useRef<number | null>(
    result.isFirstOfDay || stats.mandarinsPeeled <= 1
      ? 3 + Math.floor(Math.random() * 6)
      : null,
  );
  const hitGoldOrBetterRef = useRef(false);
  const eatenCountRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const seqRef = useRef(0);
  const pendingGiftRef = useRef<{ link: string } | null>(null);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => setEntered(true));
    return () => {
      window.cancelAnimationFrame(raf);
      for (const t of timersRef.current) {
        window.clearTimeout(t);
      }
      timersRef.current = [];
    };
  }, []);

  const activeSlices = useMemo(
    () => slices.filter((s) => s.status === 'active'),
    [slices],
  );
  const slicesLeft = activeSlices.length;
  const isLastSliceDilemma = slicesLeft === 1 && !showSummary;

  const markBroken = (key: string) => {
    setBrokenAssets((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const spawnJuiceDroplets = useCallback((cx: number, cy: number) => {
    const burst: Droplet[] = [
      { id: ++seqRef.current, x: cx, y: cy, dx: -36, dy: -16, size: 8 },
      { id: ++seqRef.current, x: cx, y: cy, dx: -14, dy: 34, size: 6 },
      { id: ++seqRef.current, x: cx, y: cy, dx: 22, dy: 32, size: 7 },
      { id: ++seqRef.current, x: cx, y: cy, dx: 38, dy: -10, size: 6 },
    ];
    setDroplets((prev) => [...prev, ...burst]);
    const t = window.setTimeout(() => {
      const ids = new Set(burst.map((b) => b.id));
      setDroplets((prev) => prev.filter((d) => !ids.has(d.id)));
    }, 520);
    timersRef.current.push(t);
  }, []);

  const handleEatSlice = useCallback(
    async (
      sliceId: number,
      stageX: number,
      stageY: number,
      isFinalSlice = false,
    ) => {
      // Prevent eating the final slice via direct rosette tap when in dilemma —
      // user can still tap it or click "Съесть самому", both trigger eating cleanly.
      setSlices((prev) =>
        prev.map((s) => (s.id === sliceId ? { ...s, status: 'eating' } : s)),
      );

      eatenCountRef.current += 1;
      const eatNum = eatenCountRef.current;
      setEatenCount(eatNum);

      const rarity = rollSeedRarity(
        eatNum,
        guaranteedGoldSliceRef.current,
        hitGoldOrBetterRef.current,
      );
      if (rarity === 'gold' || rarity === 'legendary') {
        hitGoldOrBetterRef.current = true;
      }

      soundEngine.playBiteJuicy();
      spawnJuiceDroplets(stageX, stageY);

      let bonusTickets = 0;
      if (rarity === 'none') {
        maxBridge.hapticImpact('light');
        setBanner({
          id: ++seqRef.current,
          rarity: 'none',
          label: 'Сочная! Без косточек',
          tickets: 0,
        });
      } else {
        const meta = SEED_META[rarity];
        bonusTickets = meta.tickets;

        if (rarity === 'common') {
          maxBridge.hapticImpact('light');
        } else if (rarity === 'silver') {
          maxBridge.hapticImpact('medium');
          soundEngine.playTicketChime();
        } else if (rarity === 'gold') {
          maxBridge.hapticNotification('success');
          soundEngine.playGlossDing();
          setFestiveFlash('gold');
          const ft = window.setTimeout(() => setFestiveFlash(null), 700);
          timersRef.current.push(ft);
        } else {
          maxBridge.hapticNotification('success');
          soundEngine.playGlossDing();
          setFestiveFlash('legendary');
          const ft = window.setTimeout(() => setFestiveFlash(null), 950);
          timersRef.current.push(ft);
        }

        const popId = ++seqRef.current;
        setPoppingSeeds((prev) => [
          ...prev,
          {
            id: popId,
            rarity,
            startX: stageX,
            startY: stageY,
            tickets: bonusTickets,
          },
        ]);
        setBanner({
          id: popId,
          rarity,
          label: meta.revealText,
          tickets: bonusTickets,
        });

        const landTimer = window.setTimeout(() => {
          setSeedHaul((prev) => ({ ...prev, [rarity]: prev[rarity] + 1 }));
          setPulsingRarity(rarity);
          const clearPulse = window.setTimeout(() => setPulsingRarity(null), 420);
          timersRef.current.push(clearPulse);
        }, 260);
        timersRef.current.push(landTimer);

        const cleanupPop = window.setTimeout(() => {
          setPoppingSeeds((prev) => prev.filter((p) => p.id !== popId));
        }, 760);
        timersRef.current.push(cleanupPop);
      }

      if (bonusTickets > 0) {
        setTicketsFromFruit((prev) => prev + bonusTickets);
      }

      const removeTimer = window.setTimeout(() => {
        setSlices((prev) =>
          prev.map((s) => (s.id === sliceId ? { ...s, status: 'gone' } : s)),
        );
      }, 320);
      timersRef.current.push(removeTimer);

      if (isFinalSlice) {
        setLastSliceOutcome('eaten');
        const summaryTimer = window.setTimeout(() => {
          setShowSummary(true);
        }, 760);
        timersRef.current.push(summaryTimer);
      }

      try {
        const res = await apiClient.recordEatSlice(
          result.sessionId,
          bonusTickets,
        );
        onStatsUpdated(res.stats);
      } catch {
        if (bonusTickets > 0) {
          onStatsUpdated({
            ...stats,
            slicesEaten: stats.slicesEaten + 1,
            ticketsTotal: stats.ticketsTotal + bonusTickets,
          });
        }
      }
    },
    [onStatsUpdated, result.sessionId, spawnJuiceDroplets, stats],
  );

  const handleShareLastSlice = useCallback(async () => {
    if (busyShare) return;
    const target = activeSlices[0];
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
        text: 'Оставил тебе последнюю сочную дольку мандарина 🍊 Успей слопать и найти счастливую косточку!',
        link,
      });

      if (shareStatus === 'shared') {
        pendingGiftRef.current = null;
        maxBridge.hapticNotification('success');
        soundEngine.playTicketChime();

        setSlices((prev) =>
          prev.map((s) =>
            s.id === target.id ? { ...s, status: 'sharing' } : s,
          ),
        );
        setTicketsFromFruit((prev) => prev + 2);
        setLastSliceOutcome('shared');

        const updatedStats = await apiClient
          .awardBonusTickets(2)
          .catch(() => null);
        if (updatedStats) {
          onStatsUpdated(updatedStats);
        } else {
          onStatsUpdated({
            ...stats,
            slicesShared: stats.slicesShared + 1,
            ticketsTotal: stats.ticketsTotal + 2,
          });
        }

        const t = window.setTimeout(() => {
          setSlices((prev) =>
            prev.map((s) =>
              s.id === target.id ? { ...s, status: 'gone' } : s,
            ),
          );
          setShowSummary(true);
        }, 420);
        timersRef.current.push(t);
      }
    } catch {
      // Ignore transient share errors
    } finally {
      setBusyShare(false);
    }
  }, [activeSlices, busyShare, onStatsUpdated, result.sessionId, stats]);

  const handleSaveCard = async () => {
    if (savingCard) return;
    setSavingCard(true);
    try {
      maxBridge.hapticImpact('light');
      await generateAndDownloadStoryCard({
        result: { ...result, seedHaul },
        stats,
        userName,
        seedHaul,
      });
      setCardSavedHint(true);
      const t = window.setTimeout(() => setCardSavedHint(false), 2400);
      timersRef.current.push(t);
    } finally {
      setSavingCard(false);
    }
  };

  const totalSeedsFound =
    seedHaul.common + seedHaul.silver + seedHaul.gold + seedHaul.legendary;

  return (
    <section
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '10px 18px 20px',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Subtle festive screen glow flash on Gold / Legendary seed */}
      {festiveFlash && (
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 5,
            background:
              festiveFlash === 'legendary'
                ? 'radial-gradient(circle at 50% 44%, rgba(255, 196, 61, 0.36) 0%, rgba(255, 107, 0, 0.14) 52%, transparent 80%)'
                : 'radial-gradient(circle at 50% 44%, rgba(255, 206, 86, 0.26) 0%, transparent 72%)',
            animation: 'festivePulse 700ms ease-out forwards',
          }}
        />
      )}

      {/* TOP HEADER */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 5,
          opacity: entered ? 1 : 0,
          transform: entered ? 'translateY(0)' : 'translateY(-10px)',
          transition: 'opacity 280ms ease, transform 320ms var(--ease-spring)',
          zIndex: 10,
        }}
      >
        {showSummary ? (
          <>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 12px',
                borderRadius: 999,
                backgroundColor:
                  lastSliceOutcome === 'shared'
                    ? 'rgba(31, 110, 67, 0.13)'
                    : 'rgba(255, 107, 0, 0.13)',
                color:
                  lastSliceOutcome === 'shared'
                    ? 'var(--leaf-green)'
                    : 'var(--citrus-signal)',
                fontSize: 11.5,
                fontWeight: 800,
                letterSpacing: '0.04em',
              }}
            >
              {lastSliceOutcome === 'shared'
                ? 'ПОСЛЕДНЯЯ ДОЛЬКА ПОДАРЕНА · +2 БИЛЕТА'
                : 'ВСЕ 10 ДОЛЕК СЪЕДЕНЫ!'}
            </div>
            <h2
              style={{
                margin: 0,
                fontSize: 25,
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--ink-primary)',
                lineHeight: 1.12,
              }}
            >
              УЛОВ ИЗ МАНДАРИНА
            </h2>
          </>
        ) : isLastSliceDilemma ? (
          <>
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 12px',
                borderRadius: 999,
                backgroundColor: 'rgba(255, 196, 61, 0.22)',
                border: '1px solid rgba(245, 158, 11, 0.42)',
                color: '#9A3412',
                fontSize: 11.5,
                fontWeight: 800,
                letterSpacing: '0.04em',
              }}
            >
              ФИНАЛЬНЫЙ ВЫБОР · 1 ИЗ 10
            </div>
            <h2
              style={{
                margin: 0,
                fontSize: 23,
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--ink-primary)',
                lineHeight: 1.12,
              }}
            >
              ОСТАЛАСЬ ПОСЛЕДНЯЯ ДОЛЬКА
            </h2>
            <p
              style={{
                margin: 0,
                fontSize: 14,
                fontWeight: 600,
                color: 'var(--ink-muted)',
              }}
            >
              Поделиться долькой или съесть самому?
            </p>
          </>
        ) : (
          <>
            <div
              className="tabular-nums"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '4px 12px',
                borderRadius: 999,
                backgroundColor: 'rgba(255, 107, 0, 0.12)',
                color: 'var(--citrus-signal)',
                fontSize: 12,
                fontWeight: 800,
                letterSpacing: '0.03em',
              }}
            >
              Осталось: {slicesLeft} из 10
            </div>
            <h2
              style={{
                margin: 0,
                fontSize: 22,
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--ink-primary)',
                lineHeight: 1.12,
              }}
            >
              ЕШЬ ДОЛЬКИ И ИЩИ КОСТОЧКИ
            </h2>
            <p
              style={{
                margin: 0,
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--ink-muted)',
              }}
            >
              Тапни по дольке — узнай, что внутри
            </p>
          </>
        )}
      </div>

      {/* CENTER STAGE: 10-Slice Rosette Dish OR Last-Slice Pedestal OR Festive Summary */}
      {!showSummary ? (
        <div
          style={{
            position: 'relative',
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10,
            zIndex: 10,
          }}
        >
          {/* Dish Arena */}
          <div
            className="touch-none"
            style={{
              position: 'relative',
              width: 288,
              height: 268,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            {/* Subtle Warm Porcelain Dish */}
            <div
              style={{
                position: 'absolute',
                width: isLastSliceDilemma ? 216 : 252,
                height: isLastSliceDilemma ? 216 : 252,
                borderRadius: '50%',
                background:
                  'radial-gradient(circle at 36% 30%, rgba(255,255,255,0.95) 0%, rgba(248,242,231,0.88) 64%, rgba(232,223,207,0.84) 100%)',
                border: isLastSliceDilemma
                  ? '2px solid rgba(255, 196, 61, 0.65)'
                  : '1.5px solid rgba(255, 255, 255, 0.92)',
                boxShadow: isLastSliceDilemma
                  ? '0 0 38px rgba(255, 196, 61, 0.34), 0 18px 34px rgba(24, 24, 27, 0.12), inset 0 2px 10px rgba(255, 255, 255, 0.95)'
                  : '0 16px 34px rgba(24, 24, 27, 0.11), inset 0 2px 10px rgba(255, 255, 255, 0.92), inset 0 -6px 14px rgba(182, 166, 140, 0.2)',
                transition: 'all 420ms var(--ease-spring)',
                pointerEvents: 'none',
              }}
            />
            {/* Inner dish rim accent */}
            <div
              style={{
                position: 'absolute',
                width: isLastSliceDilemma ? 168 : 196,
                height: isLastSliceDilemma ? 168 : 196,
                borderRadius: '50%',
                border: '1px solid rgba(216, 206, 188, 0.55)',
                transition: 'all 420ms var(--ease-spring)',
                pointerEvents: 'none',
              }}
            />

            {/* Golden Halo Pedestal glow when 1 slice remains */}
            {isLastSliceDilemma && (
              <div
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  width: 176,
                  height: 176,
                  borderRadius: '50%',
                  background:
                    'radial-gradient(circle, rgba(255, 196, 61, 0.42) 0%, rgba(255, 138, 0, 0.12) 55%, transparent 74%)',
                  animation: 'haloPulse 2.4s ease-in-out infinite',
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* Slices in Circular Rosette (or centered on pedestal for final slice) */}
            {slices.map((slice, index) => {
              if (slice.status === 'gone') return null;

              const isSingleFinal =
                slicesLeft === 1 && slice.status === 'active';
              const angleDeg = index * 36 - 90;
              const angleRad = (angleDeg * Math.PI) / 180;
              const radius = 78;
              const baseX = isSingleFinal ? 0 : Math.cos(angleRad) * radius;
              const baseY = isSingleFinal ? -4 : Math.sin(angleRad) * radius;
              const rot = isSingleFinal ? -10 : angleDeg + 90;

              let transformStr = `translate(${baseX.toFixed(1)}px, ${baseY.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${isSingleFinal ? 1.48 : 1})`;
              let opacity = 1;

              if (slice.status === 'eating') {
                transformStr = `translate(${baseX.toFixed(1)}px, ${(baseY - 12).toFixed(1)}px) rotate(${(rot + 16).toFixed(1)}deg) scale(1.22)`;
                opacity = 0;
              } else if (slice.status === 'sharing') {
                transformStr = `translate(${baseX.toFixed(1)}px, ${(baseY - 170).toFixed(1)}px) rotate(-18deg) scale(0.85)`;
                opacity = 0;
              }

              const spriteSrc = SLICE_SPRITES[slice.spriteIdx];
              const isBroken = brokenAssets[spriteSrc];
              const stageX = 144 + baseX;
              const stageY = 134 + baseY;

              return (
                <button
                  key={slice.id}
                  type="button"
                  disabled={slice.status !== 'active' || busyShare}
                  aria-label={
                    isSingleFinal
                      ? 'Последняя долька — нажми, чтобы съесть самому'
                      : `Долька ${index + 1} — нажми, чтобы съесть`
                  }
                  onClick={() => {
                    if (slice.status !== 'active' || busyShare) return;
                    void handleEatSlice(
                      slice.id,
                      stageX,
                      stageY,
                      isSingleFinal,
                    );
                  }}
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: 82,
                    height: 82,
                    marginLeft: -41,
                    marginTop: -41,
                    transform: transformStr,
                    opacity,
                    transition:
                      'transform 380ms var(--ease-spring), opacity 260ms ease',
                    zIndex: isSingleFinal ? 24 : 14,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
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
                        filter: isSingleFinal
                          ? 'drop-shadow(0 14px 20px rgba(255, 107, 0, 0.28))'
                          : 'drop-shadow(0 6px 10px rgba(24, 24, 27, 0.16))',
                        pointerEvents: 'none',
                      }}
                    />
                  ) : (
                    <FallbackSegmentSvg index={slice.spriteIdx} />
                  )}
                </button>
              );
            })}

            {/* Juicy bite droplets */}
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
                  background:
                    'radial-gradient(circle at 35% 35%, #FFD166, #FF6B00)',
                  boxShadow: '0 1px 4px rgba(255, 107, 0, 0.45)',
                  pointerEvents: 'none',
                  zIndex: 35,
                  animation: 'dropletPop 460ms ease-out forwards',
                  ['--dx' as string]: `${d.dx}px`,
                  ['--dy' as string]: `${d.dy}px`,
                }}
              />
            ))}

            {/* Popping seed flying down from bitten slice toward Ceramic Seed Saucer */}
            {poppingSeeds.map((pop) => {
              const meta = SEED_META[pop.rarity];
              return (
                <div
                  key={pop.id}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: pop.startX,
                    top: pop.startY,
                    zIndex: 42,
                    pointerEvents: 'none',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    animation: 'seedPopToSaucer 700ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
                  }}
                >
                  <div
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: '50%',
                      backgroundColor: '#FFFFFF',
                      border: `2px solid ${meta.border}`,
                      boxShadow: `0 6px 18px ${meta.glow}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      padding: 4,
                    }}
                  >
                    <SeedIcon
                      rarity={pop.rarity}
                      size={26}
                      broken={Boolean(brokenAssets[meta.assetUrl])}
                      onBroken={() => markBroken(meta.assetUrl)}
                    />
                  </div>
                  {pop.tickets > 0 && (
                    <span
                      style={{
                        marginTop: 2,
                        padding: '1px 7px',
                        borderRadius: 999,
                        backgroundColor: 'var(--citrus-primary)',
                        color: '#FFFFFF',
                        fontSize: 11,
                        fontWeight: 800,
                        boxShadow: '0 4px 10px rgba(255, 107, 0, 0.35)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      +{pop.tickets}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          {/* Live Discovery Banner (always reserves height so dish doesn't jump) */}
          <div
            style={{
              minHeight: 34,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {banner ? (
              <div
                key={banner.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '6px 14px',
                  borderRadius: 999,
                  background:
                    banner.rarity === 'none'
                      ? 'rgba(255, 255, 255, 0.84)'
                      : SEED_META[banner.rarity].bg,
                  border: `1px solid ${
                    banner.rarity === 'none'
                      ? 'rgba(24, 24, 27, 0.1)'
                      : SEED_META[banner.rarity].border
                  }`,
                  color:
                    banner.rarity === 'none'
                      ? 'var(--ink-primary)'
                      : SEED_META[banner.rarity].accent,
                  fontSize: 13,
                  fontWeight: 800,
                  boxShadow: '0 6px 16px rgba(24, 24, 27, 0.06)',
                  animation: 'bannerPop 280ms var(--ease-spring) both',
                }}
              >
                {banner.rarity !== 'none' &&
                  (() => {
                    const meta = SEED_META[banner.rarity];
                    return (
                      <SeedIcon
                        rarity={banner.rarity}
                        size={18}
                        broken={Boolean(brokenAssets[meta.assetUrl])}
                        onBroken={() => markBroken(meta.assetUrl)}
                      />
                    );
                  })()}
                <span>{banner.label}</span>
              </div>
            ) : (
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--ink-muted)',
                  opacity: 0.85,
                }}
              >
                Серебряные, золотые и легендарные косточки дают билеты
              </div>
            )}
          </div>

          {/* Ceramic Seed Saucer (Блюдце для косточек) */}
          <div
            style={{
              width: '100%',
              padding: '10px 12px 11px',
              borderRadius: 22,
              background:
                'linear-gradient(180deg, rgba(255,255,255,0.92) 0%, rgba(247,241,231,0.88) 100%)',
              border: '1px solid rgba(216, 206, 188, 0.78)',
              boxShadow:
                '0 10px 24px rgba(24, 24, 27, 0.07), inset 0 1px 0 rgba(255,255,255,0.9)',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 8,
                paddingLeft: 2,
                paddingRight: 2,
              }}
            >
              <span
                style={{
                  fontSize: 11,
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                  color: 'var(--ink-muted)',
                }}
              >
                Блюдце для косточек
              </span>
              <span
                className="tabular-nums"
                style={{
                  fontSize: 11.5,
                  fontWeight: 800,
                  color: 'var(--citrus-signal)',
                }}
              >
                Найдено: {totalSeedsFound}
              </span>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: 6,
              }}
            >
              {SEED_ORDER.map((rarity) => {
                const meta = SEED_META[rarity];
                const count = seedHaul[rarity];
                const isPulsing = pulsingRarity === rarity;
                return (
                  <div
                    key={rarity}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 3,
                      padding: '7px 4px',
                      borderRadius: 14,
                      background:
                        count > 0 ? meta.bg : 'rgba(24, 24, 27, 0.03)',
                      border: `1px solid ${
                        count > 0 ? meta.border : 'rgba(24, 24, 27, 0.06)'
                      }`,
                      transform: isPulsing ? 'scale(1.08)' : 'scale(1)',
                      boxShadow: isPulsing ? `0 0 14px ${meta.glow}` : 'none',
                      transition:
                        'transform 260ms var(--ease-spring), background-color 220ms ease, box-shadow 240ms ease',
                    }}
                  >
                    <SeedIcon
                      rarity={rarity}
                      size={22}
                      broken={Boolean(brokenAssets[meta.assetUrl])}
                      onBroken={() => markBroken(meta.assetUrl)}
                    />
                    <span
                      className="tabular-nums"
                      style={{
                        fontSize: 15,
                        fontWeight: 800,
                        lineHeight: 1.05,
                        color: count > 0 ? meta.accent : 'var(--ink-muted)',
                      }}
                    >
                      {count}
                    </span>
                    <span
                      style={{
                        fontSize: 9.5,
                        fontWeight: 700,
                        color: 'var(--ink-muted)',
                        textAlign: 'center',
                        lineHeight: 1.1,
                      }}
                    >
                      {meta.shortLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* FESTIVE COMPLETION SUMMARY CARD */
        <div
          style={{
            width: '100%',
            padding: '18px 16px',
            borderRadius: 26,
            background:
              'linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(250,245,235,0.92) 100%)',
            border: '1px solid rgba(216, 206, 188, 0.85)',
            boxShadow: '0 16px 38px rgba(24, 24, 27, 0.1)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
            animation: 'crateBounce 380ms var(--ease-spring) both',
            zIndex: 10,
          }}
        >
          {/* Total Tickets Earned Pill */}
          <div
            className="tabular-nums"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '6px 14px',
              borderRadius: 999,
              backgroundColor: 'rgba(255, 107, 0, 0.12)',
              color: 'var(--citrus-signal)',
              fontSize: 14,
              fontWeight: 800,
            }}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path
                d="M3 8.5A2.5 2.5 0 015.5 6h13A2.5 2.5 0 0121 8.5V10a2 2 0 100 4v1.5a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 15.5V14a2 2 0 100-4V8.5z"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <path
                d="M9.5 6.5v11"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeDasharray="2 2.5"
                strokeLinecap="round"
              />
            </svg>
            <span>
              +{ticketsFromFruit} билет
              {ticketsFromFruit === 1
                ? ''
                : ticketsFromFruit >= 2 && ticketsFromFruit <= 4
                  ? 'а'
                  : 'ов'}{' '}
              за этот мандарин
            </span>
          </div>

          {/* Seed Haul Grid */}
          <div
            style={{
              width: '100%',
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: 6,
            }}
          >
            {SEED_ORDER.map((rarity) => {
              const meta = SEED_META[rarity];
              const count = seedHaul[rarity];
              return (
                <div
                  key={rarity}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 4,
                    padding: '9px 4px',
                    borderRadius: 14,
                    background: count > 0 ? meta.bg : 'rgba(24, 24, 27, 0.03)',
                    border: `1px solid ${
                      count > 0 ? meta.border : 'rgba(24, 24, 27, 0.07)'
                    }`,
                  }}
                >
                  <SeedIcon
                    rarity={rarity}
                    size={24}
                    broken={Boolean(brokenAssets[meta.assetUrl])}
                    onBroken={() => markBroken(meta.assetUrl)}
                  />
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 16,
                      fontWeight: 800,
                      color: count > 0 ? meta.accent : 'var(--ink-muted)',
                    }}
                  >
                    {count}
                  </span>
                  <span
                    style={{
                      fontSize: 9.5,
                      fontWeight: 700,
                      color: 'var(--ink-muted)',
                      textAlign: 'center',
                    }}
                  >
                    {meta.shortLabel}
                  </span>
                </div>
              );
            })}
          </div>

          {/* 2027 Prediction */}
          <div
            style={{
              width: '100%',
              padding: '12px 14px',
              borderRadius: 16,
              backgroundColor: 'rgba(255, 255, 255, 0.85)',
              border: '1px solid rgba(216, 206, 188, 0.65)',
              textAlign: 'center',
            }}
          >
            <div
              style={{
                fontSize: 10.5,
                fontWeight: 800,
                letterSpacing: '0.06em',
                color: 'var(--citrus-signal)',
                marginBottom: 4,
              }}
            >
              ПРОГНОЗ НА 2027 ГОД
            </div>
            <div
              style={{
                fontSize: 13.5,
                fontWeight: 600,
                color: 'var(--ink-primary)',
                lineHeight: 1.38,
              }}
            >
              «{result.predictionText}»
            </div>
          </div>

          <div
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--ink-muted)',
            }}
          >
            Съедено долек: {eatenCount} · Всего билетов: {stats.ticketsTotal}
          </div>
        </div>
      )}

      {/* BOTTOM ACTION STACK */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 9,
          zIndex: 10,
        }}
      >
        {isLastSliceDilemma ? (
          <>
            <button
              type="button"
              disabled={busyShare}
              onClick={() => void handleShareLastSlice()}
              style={{
                width: '100%',
                height: 54,
                borderRadius: 999,
                backgroundColor: 'var(--citrus-primary)',
                color: '#FFFFFF',
                fontSize: 16,
                fontWeight: 800,
                letterSpacing: '0.01em',
                boxShadow: '0 10px 24px rgba(255, 107, 0, 0.3)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              <span>
                {busyShare ? 'Готовим дольку...' : 'Поделиться долькой'}
              </span>
              {!busyShare && (
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '2px 8px',
                    borderRadius: 999,
                    backgroundColor: 'rgba(255, 255, 255, 0.22)',
                  }}
                >
                  +2 билета
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={busyShare}
              onClick={() => {
                const last = activeSlices[0];
                if (!last) return;
                void handleEatSlice(last.id, 144, 130, true);
              }}
              style={{
                width: '100%',
                height: 52,
                borderRadius: 999,
                backgroundColor: 'rgba(255, 255, 255, 0.84)',
                backdropFilter: 'blur(8px)',
                WebkitBackdropFilter: 'blur(8px)',
                border: '1.5px solid rgba(24, 24, 27, 0.16)',
                color: 'var(--ink-primary)',
                fontSize: 15.5,
                fontWeight: 800,
                letterSpacing: '0.01em',
              }}
            >
              Съесть самому
            </button>
          </>
        ) : showSummary ? (
          <>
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
              Почистить ещё мандарин
            </button>

            <div
              style={{
                width: '100%',
                display: 'grid',
                gridTemplateColumns: '1fr 1fr',
                gap: 8,
              }}
            >
              <button
                type="button"
                disabled={savingCard}
                onClick={() => void handleSaveCard()}
                style={{
                  height: 46,
                  borderRadius: 999,
                  backgroundColor: 'rgba(255, 255, 255, 0.86)',
                  border: '1.5px solid rgba(24, 24, 27, 0.15)',
                  color: cardSavedHint
                    ? 'var(--leaf-green)'
                    : 'var(--ink-primary)',
                  fontSize: 13,
                  fontWeight: 800,
                }}
              >
                {savingCard
                  ? 'Собираем...'
                  : cardSavedHint
                    ? '✓ Сохранено'
                    : 'Карточка 9:16'}
              </button>

              <button
                type="button"
                onClick={() => {
                  maxBridge.hapticImpact('light');
                  onOpenPrank();
                }}
                style={{
                  height: 46,
                  borderRadius: 999,
                  backgroundColor: 'rgba(255, 255, 255, 0.86)',
                  border: '1.5px solid rgba(24, 24, 27, 0.15)',
                  color: 'var(--ink-primary)',
                  fontSize: 13,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                }}
              >
                <CurvedPeelIcon />
                <span>Пранк кожурой</span>
              </button>
            </div>
          </>
        ) : (
          /* Eating phase (slicesLeft > 1): clean single focus on tapping slices */
          <div
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              paddingTop: 2,
            }}
          >
            <button
              type="button"
              onClick={() => {
                maxBridge.hapticImpact('light');
                onOpenPrank();
              }}
              style={{
                height: 40,
                padding: '0 16px',
                borderRadius: 999,
                backgroundColor: 'rgba(255, 255, 255, 0.78)',
                border: '1px solid rgba(24, 24, 27, 0.13)',
                color: 'var(--ink-muted)',
                fontSize: 12.5,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <CurvedPeelIcon />
              <span>Пранк кожурой</span>
            </button>
          </div>
        )}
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
        @keyframes seedPopToSaucer {
          0% {
            opacity: 0;
            transform: translate(-50%, -50%) scale(0.45);
          }
          24% {
            opacity: 1;
            transform: translate(-50%, -84%) scale(1.15);
          }
          75% {
            opacity: 1;
            transform: translate(-50%, 62px) scale(0.95);
          }
          100% {
            opacity: 0;
            transform: translate(-50%, 118px) scale(0.55);
          }
        }
        @keyframes bannerPop {
          from {
            opacity: 0;
            transform: translateY(6px) scale(0.94);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        @keyframes crateBounce {
          from {
            opacity: 0;
            transform: scale(0.94) translateY(10px);
          }
          to {
            opacity: 1;
            transform: scale(1) translateY(0);
          }
        }
        @keyframes haloPulse {
          0%, 100% {
            transform: scale(0.95);
            opacity: 0.75;
          }
          50% {
            transform: scale(1.07);
            opacity: 1;
          }
        }
        @keyframes festivePulse {
          0% {
            opacity: 0;
          }
          25% {
            opacity: 1;
          }
          100% {
            opacity: 0;
          }
        }
      `}</style>
    </section>
  );
};

const SeedIcon: React.FC<{
  rarity: Exclude<SeedRarity, 'none'>;
  size: number;
  broken: boolean;
  onBroken: () => void;
}> = ({ rarity, size, broken, onBroken }) => {
  const meta = SEED_META[rarity];
  if (!broken) {
    return (
      <img
        src={meta.assetUrl}
        alt=""
        draggable={false}
        onError={onBroken}
        style={{
          width: size,
          height: size,
          objectFit: 'contain',
          filter:
            rarity === 'gold' || rarity === 'legendary'
              ? `drop-shadow(0 2px 6px ${meta.glow})`
              : 'drop-shadow(0 2px 4px rgba(24, 24, 27, 0.16))',
        }}
      />
    );
  }
  // Crisp inline SVG teardrop seed fallback per rarity
  const fills: Record<Exclude<SeedRarity, 'none'>, [string, string]> = {
    common: ['#F3E2C7', '#C9A87C'],
    silver: ['#F1F5F9', '#94A3B8'],
    gold: ['#FEF08A', '#F59E0B'],
    legendary: ['#FFEDD5', '#FF6B00'],
  };
  const [c1, c2] = fills[rarity];
  const gradId = `seed-fb-${rarity}-${size}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={c1} />
          <stop offset="100%" stopColor={c2} />
        </linearGradient>
      </defs>
      <path
        d="M16 4C20 10 24 15.5 24 20.5C24 25 20.4 28 16 28C11.6 28 8 25 8 20.5C8 15.5 12 10 16 4Z"
        fill={`url(#${gradId})`}
        stroke={meta.accent}
        strokeWidth="1.6"
      />
      <path
        d="M13 18C13 15.5 14.5 12.5 16 10"
        stroke="rgba(255,255,255,0.75)"
        strokeWidth="1.8"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
};

const CurvedPeelIcon: React.FC = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M8.5 4.5C13 4.5 17 7.2 15.5 10.2C14 13.2 8 12.2 8.2 15.6C8.4 18.2 13 19.8 16.8 18.8"
      stroke="#FF6B00"
      strokeWidth="3.4"
      strokeLinecap="round"
    />
    <path
      d="M9.4 5.2C13 5.2 15.8 7.4 14.5 9.8C13.2 12.2 8.2 11.8 8.6 15.4"
      stroke="#F5EFE4"
      strokeWidth="1.2"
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
