import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiClient } from '../api/apiClient';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
import type {
  PhaseShareSlicesProps,
  SeedHaul,
  SeedRarity,
  UserStats,
} from '../types/game';
import { generateAndDownloadStoryCard } from '../utils/storyCardGenerator';

const SLICE_SPRITES = [
  ASSET_URLS.sliceRegular1,
  ASSET_URLS.sliceRegular2,
  ASSET_URLS.sliceRegular3,
] as const;

const BITE_DURATION_MS = 340;
const FLY_DURATION_MS = 620;
const FLY_LAND_MS = 450;
const SHARE_FLOAT_MS = 650;
const NONE_SHOWCASE_MS = 650;

type RevealStage = 'bite' | 'showcase' | 'fly';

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

interface ActiveReveal {
  id: number;
  sliceId: number;
  rarity: SeedRarity;
  tickets: number;
  stage: RevealStage;
}

interface FlyingSeed {
  id: number;
  rarity: Exclude<SeedRarity, 'none'>;
  tickets: number;
}

interface SeedMeta {
  rarity: Exclude<SeedRarity, 'none'>;
  shortLabel: string;
  pillText: string;
  tickets: number;
  assetUrl: string;
  accent: string;
  bg: string;
  border: string;
  glow: string;
  medallionSize: number;
  iconSize: number;
  holdMs: number;
  saucerOffsetX: number;
}

const SEED_META: Record<Exclude<SeedRarity, 'none'>, SeedMeta> = {
  common: {
    rarity: 'common',
    shortLabel: 'Обычная',
    pillText: 'Обычная косточка',
    tickets: 0,
    assetUrl: ASSET_URLS.seedCommon,
    accent: '#785A3C',
    bg: 'rgba(120, 90, 60, 0.1)',
    border: 'rgba(120, 90, 60, 0.28)',
    glow: 'rgba(120, 90, 60, 0.24)',
    medallionSize: 72,
    iconSize: 52,
    holdMs: 720,
    saucerOffsetX: -102,
  },
  silver: {
    rarity: 'silver',
    shortLabel: 'Серебр. +1',
    pillText: 'СЕРЕБРЯНАЯ · +1 БИЛЕТ',
    tickets: 1,
    assetUrl: ASSET_URLS.seedSilver,
    accent: '#475569',
    bg: 'rgba(148, 163, 184, 0.18)',
    border: 'rgba(100, 116, 139, 0.4)',
    glow: 'rgba(148, 163, 184, 0.56)',
    medallionSize: 80,
    iconSize: 58,
    holdMs: 1050,
    saucerOffsetX: -34,
  },
  gold: {
    rarity: 'gold',
    shortLabel: 'Золотая +2',
    pillText: 'ЗОЛОТАЯ КОСТОЧКА! · +2 БИЛЕТА',
    tickets: 2,
    assetUrl: ASSET_URLS.seedGold,
    accent: '#B45309',
    bg: 'rgba(255, 196, 61, 0.22)',
    border: 'rgba(245, 158, 11, 0.52)',
    glow: 'rgba(255, 196, 61, 0.72)',
    medallionSize: 88,
    iconSize: 64,
    holdMs: 1250,
    saucerOffsetX: 34,
  },
  legendary: {
    rarity: 'legendary',
    shortLabel: 'Легенд. +5',
    pillText: 'ЛЕГЕНДАРНАЯ! · +5 БИЛЕТОВ',
    tickets: 5,
    assetUrl: ASSET_URLS.seedLegendary,
    accent: '#9A3412',
    bg: 'linear-gradient(135deg, rgba(255, 224, 130, 0.36), rgba(255, 107, 0, 0.22))',
    border: 'rgba(255, 107, 0, 0.58)',
    glow: 'rgba(255, 138, 0, 0.82)',
    medallionSize: 96,
    iconSize: 70,
    holdMs: 1500,
    saucerOffsetX: 102,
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
  // Grounded early bites (bites #1 and #2): ONLY none / common / silver
  if (eatNumber <= 2) {
    const r = Math.random();
    if (r < 0.3) return 'none'; // 30%
    if (r < 0.82) return 'common'; // 52%
    return 'silver'; // 18%
  }

  // Day-1 guarantee: at least one gold drops naturally across bites #4..#7
  if (
    guaranteedGoldSlice !== null &&
    !alreadyHitGoldOrBetter &&
    eatNumber === guaranteedGoldSlice
  ) {
    return 'gold';
  }

  const r = Math.random();
  if (r < 0.28) return 'none'; // 28%
  if (r < 0.74) return 'common'; // 46%
  if (r < 0.9) return 'silver'; // 16%
  if (r < 0.98) return 'gold'; // 8%
  return 'legendary'; // 2%
}

function formatTicketsWord(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return 'билетов';
  if (mod10 === 1) return 'билет';
  if (mod10 >= 2 && mod10 <= 4) return 'билета';
  return 'билетов';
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
    'shared' | 'eaten' | null
  >(null);
  const [showSummary, setShowSummary] = useState(false);
  const [droplets, setDroplets] = useState<Droplet[]>([]);
  const [activeReveal, setActiveReveal] = useState<ActiveReveal | null>(null);
  const [flyingSeeds, setFlyingSeeds] = useState<FlyingSeed[]>([]);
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

  // Day-1 guaranteed gold seed discovery across bites #4..#7 of a player's first fruit
  const guaranteedGoldSliceRef = useRef<number | null>(
    result.isFirstOfDay || stats.mandarinsPeeled <= 1
      ? 4 + Math.floor(Math.random() * 4)
      : null,
  );
  const hitGoldOrBetterRef = useRef(false);
  const eatenCountRef = useRef(0);
  const activeRevealStageRef = useRef<RevealStage | null>(null);
  const activeRevealIdRef = useRef<number | null>(null);
  const statsRef = useRef<UserStats>(stats);
  statsRef.current = stats;

  const isMountedRef = useRef(true);
  const timersRef = useRef<Set<number>>(new Set());
  const seqRef = useRef(0);
  const pendingGiftRef = useRef<{ link: string } | null>(null);

  const scheduleTimer = useCallback((fn: () => void, ms: number): number => {
    const id = window.setTimeout(() => {
      timersRef.current.delete(id);
      if (isMountedRef.current) {
        fn();
      }
    }, ms);
    timersRef.current.add(id);
    return id;
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    const raf = window.requestAnimationFrame(() => {
      if (isMountedRef.current) setEntered(true);
    });
    return () => {
      isMountedRef.current = false;
      window.cancelAnimationFrame(raf);
      timersRef.current.forEach((t) => window.clearTimeout(t));
      timersRef.current.clear();
    };
  }, []);

  const activeSlices = useMemo(
    () => slices.filter((s) => s.status === 'active'),
    [slices],
  );
  const slicesLeft = activeSlices.length;

  // Keep slice #10 on the ring while slice #9's bite/showcase is still playing
  const isFinishingNinthSlice =
    slicesLeft === 1 &&
    lastSliceOutcome === null &&
    activeReveal !== null &&
    activeReveal.stage !== 'fly';

  // Sticky dilemma state: never flashes back to "Осталось: 0 из 10" during outgoing animations
  const isLastSliceDilemma =
    ((slicesLeft === 1 && !isFinishingNinthSlice) ||
      lastSliceOutcome !== null) &&
    !showSummary;

  const isRevealLocked =
    activeReveal !== null && activeReveal.stage !== 'fly';

  const showFirstSliceCue =
    eatenCount === 0 &&
    !activeReveal &&
    !isLastSliceDilemma &&
    !showSummary;

  const markBroken = (key: string) => {
    setBrokenAssets((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const spawnJuiceDroplets = useCallback(
    (cx: number, cy: number) => {
      const burst: Droplet[] = [
        { id: ++seqRef.current, x: cx, y: cy, dx: -40, dy: -22, size: 8 },
        { id: ++seqRef.current, x: cx, y: cy, dx: -18, dy: 38, size: 6 },
        { id: ++seqRef.current, x: cx, y: cy, dx: 24, dy: 34, size: 7 },
        { id: ++seqRef.current, x: cx, y: cy, dx: 42, dy: -14, size: 7 },
        { id: ++seqRef.current, x: cx, y: cy, dx: -6, dy: -42, size: 6 },
        { id: ++seqRef.current, x: cx, y: cy, dx: 30, dy: 16, size: 5 },
      ];
      setDroplets((prev) => [...prev, ...burst]);
      scheduleTimer(() => {
        const ids = new Set(burst.map((b) => b.id));
        setDroplets((prev) => prev.filter((d) => !ids.has(d.id)));
      }, 520);
    },
    [scheduleTimer],
  );

  const handleEatSlice = useCallback(
    (
      sliceId: number,
      stageX: number,
      stageY: number,
      isFinalSlice = false,
    ) => {
      // Input guard: ignore rapid taps during 'bite' and 'showcase' (unlocked once 'fly' starts)
      if (
        activeRevealStageRef.current === 'bite' ||
        activeRevealStageRef.current === 'showcase'
      ) {
        return;
      }

      const revealId = ++seqRef.current;
      eatenCountRef.current += 1;
      const eatNum = eatenCountRef.current;
      setEatenCount(eatNum);

      if (isFinalSlice) {
        setLastSliceOutcome('eaten');
      }

      const rarity = rollSeedRarity(
        eatNum,
        guaranteedGoldSliceRef.current,
        hitGoldOrBetterRef.current,
      );
      if (rarity === 'gold' || rarity === 'legendary') {
        hitGoldOrBetterRef.current = true;
      }

      const bonusTickets = rarity === 'none' ? 0 : SEED_META[rarity].tickets;

      // Fire API recording immediately, but sync top-bar stats update with saucer landing
      let landed = false;
      let resolvedStats: UserStats | null = null;
      const applyStatsIfReady = () => {
        if (!isMountedRef.current || !resolvedStats) return;
        onStatsUpdated(resolvedStats);
        resolvedStats = null;
      };

      void apiClient
        .recordEatSlice(result.sessionId, bonusTickets)
        .then((res) => {
          resolvedStats = res.stats;
          if (landed) {
            applyStatsIfReady();
          }
        })
        .catch(() => {
          resolvedStats = {
            ...statsRef.current,
            slicesEaten: statsRef.current.slicesEaten + 1,
            ticketsTotal: statsRef.current.ticketsTotal + bonusTickets,
          };
          if (landed) {
            applyStatsIfReady();
          }
        });

      // Beat 1 ('bite', 0-340ms)
      activeRevealStageRef.current = 'bite';
      activeRevealIdRef.current = revealId;
      setActiveReveal({
        id: revealId,
        sliceId,
        rarity,
        tickets: bonusTickets,
        stage: 'bite',
      });

      setSlices((prev) =>
        prev.map((s) => (s.id === sliceId ? { ...s, status: 'eating' } : s)),
      );

      soundEngine.playBiteJuicy();
      maxBridge.hapticImpact('light');
      spawnJuiceDroplets(stageX, stageY);

      // Transition to Beat 2 ('showcase') at 340ms
      scheduleTimer(() => {
        setSlices((prev) =>
          prev.map((s) => (s.id === sliceId ? { ...s, status: 'gone' } : s)),
        );

        activeRevealStageRef.current = 'showcase';
        activeRevealIdRef.current = revealId;
        setActiveReveal({
          id: revealId,
          sliceId,
          rarity,
          tickets: bonusTickets,
          stage: 'showcase',
        });

        if (rarity === 'silver') {
          maxBridge.hapticImpact('medium');
          soundEngine.playTicketChime();
        } else if (rarity === 'gold') {
          maxBridge.hapticNotification('success');
          soundEngine.playGlossDing();
          setFestiveFlash('gold');
          scheduleTimer(() => setFestiveFlash(null), 850);
        } else if (rarity === 'legendary') {
          maxBridge.hapticNotification('success');
          soundEngine.playGlossDing();
          setFestiveFlash('legendary');
          scheduleTimer(() => setFestiveFlash(null), 1100);
        }

        const holdMs =
          rarity === 'none' ? NONE_SHOWCASE_MS : SEED_META[rarity].holdMs;

        // Transition to Beat 3 ('fly') or finish ('none') after showcase hold
        scheduleTimer(() => {
          if (rarity === 'none') {
            landed = true;
            applyStatsIfReady();
            if (activeRevealIdRef.current === revealId) {
              activeRevealStageRef.current = null;
              activeRevealIdRef.current = null;
            }
            setActiveReveal((prev) => (prev?.id === revealId ? null : prev));
            if (isFinalSlice) {
              scheduleTimer(() => setShowSummary(true), 140);
            }
            return;
          }

          // Enter Beat 3 ('fly', 620ms) — re-enables slice tapping immediately!
          if (activeRevealIdRef.current === revealId) {
            activeRevealStageRef.current = 'fly';
          }
          setActiveReveal((prev) =>
            prev?.id === revealId ? { ...prev, stage: 'fly' } : prev,
          );
          setFlyingSeeds((prev) => [
            ...prev,
            { id: revealId, rarity, tickets: bonusTickets },
          ]);

          // Medallion lands in Блюдце для косточек -> pulse slot + increment counter + tickets
          scheduleTimer(() => {
            landed = true;
            setSeedHaul((prev) => ({ ...prev, [rarity]: prev[rarity] + 1 }));
            setPulsingRarity(rarity);
            if (bonusTickets > 0) {
              setTicketsFromFruit((prev) => prev + bonusTickets);
            }
            applyStatsIfReady();
            scheduleTimer(() => {
              setPulsingRarity((prev) => (prev === rarity ? null : prev));
            }, 420);
          }, FLY_LAND_MS);

          // Complete fly animation at 620ms
          scheduleTimer(() => {
            setFlyingSeeds((prev) => prev.filter((f) => f.id !== revealId));
            if (activeRevealIdRef.current === revealId) {
              activeRevealStageRef.current = null;
              activeRevealIdRef.current = null;
            }
            setActiveReveal((prev) => (prev?.id === revealId ? null : prev));
            if (isFinalSlice) {
              setShowSummary(true);
            }
          }, FLY_DURATION_MS);
        }, holdMs);
      }, BITE_DURATION_MS);
    },
    [onStatsUpdated, result.sessionId, scheduleTimer, spawnJuiceDroplets],
  );

  const handleShareLastSlice = useCallback(async () => {
    if (busyShare || lastSliceOutcome !== null) return;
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

      if (!isMountedRef.current) return;

      if (shareStatus === 'shared') {
        pendingGiftRef.current = null;
        maxBridge.hapticNotification('success');
        soundEngine.playTicketChime();

        setLastSliceOutcome('shared');
        setSlices((prev) =>
          prev.map((s) =>
            s.id === target.id ? { ...s, status: 'sharing' } : s,
          ),
        );
        setTicketsFromFruit((prev) => prev + 2);

        const updatedStats = await apiClient
          .awardBonusTickets(2)
          .catch(() => null);
        if (isMountedRef.current) {
          if (updatedStats) {
            onStatsUpdated(updatedStats);
          } else {
            onStatsUpdated({
              ...statsRef.current,
              slicesShared: statsRef.current.slicesShared + 1,
              ticketsTotal: statsRef.current.ticketsTotal + 2,
            });
          }
        }

        scheduleTimer(() => {
          setSlices((prev) =>
            prev.map((s) =>
              s.id === target.id ? { ...s, status: 'gone' } : s,
            ),
          );
          setShowSummary(true);
        }, SHARE_FLOAT_MS);
      }
      // If 'cancelled', stay calmly on "ОСТАЛАСЬ ПОСЛЕДНЯЯ ДОЛЬКА"
    } catch {
      // Ignore transient share errors
    } finally {
      if (isMountedRef.current) {
        setBusyShare(false);
      }
    }
  }, [
    activeSlices,
    busyShare,
    lastSliceOutcome,
    onStatsUpdated,
    result.sessionId,
    scheduleTimer,
  ]);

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
      if (!isMountedRef.current) return;
      setCardSavedHint(true);
      scheduleTimer(() => setCardSavedHint(false), 2400);
    } finally {
      if (isMountedRef.current) {
        setSavingCard(false);
      }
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
                ? 'radial-gradient(circle at 50% 44%, rgba(255, 196, 61, 0.38) 0%, rgba(255, 107, 0, 0.16) 52%, transparent 80%)'
                : 'radial-gradient(circle at 50% 44%, rgba(255, 206, 86, 0.28) 0%, transparent 72%)',
            animation: 'festivePulse 850ms ease-out forwards',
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
                ? 'ПОСЛЕДНЯЯ ДОЛЬКА ПОДАРЕНА!'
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
                backgroundColor:
                  lastSliceOutcome === 'shared'
                    ? 'rgba(31, 110, 67, 0.14)'
                    : 'rgba(255, 196, 61, 0.22)',
                border:
                  lastSliceOutcome === 'shared'
                    ? '1px solid rgba(31, 110, 67, 0.34)'
                    : '1px solid rgba(245, 158, 11, 0.42)',
                color:
                  lastSliceOutcome === 'shared'
                    ? 'var(--leaf-green)'
                    : '#9A3412',
                fontSize: 11.5,
                fontWeight: 800,
                letterSpacing: '0.04em',
              }}
            >
              {lastSliceOutcome === 'shared'
                ? 'ПОДАРОК ОТПРАВЛЕН · +2 БИЛЕТА'
                : 'ФИНАЛЬНЫЙ ВЫБОР · 1 ИЗ 10'}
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
              {lastSliceOutcome === 'shared'
                ? 'ДОЛЬКА ЛЕТИТ К ДРУГУ!'
                : 'ОСТАЛАСЬ ПОСЛЕДНЯЯ ДОЛЬКА'}
            </h2>
            <p
              style={{
                margin: 0,
                fontSize: 14,
                fontWeight: 600,
                color: 'var(--ink-muted)',
              }}
            >
              {lastSliceOutcome === 'shared'
                ? 'Щедрость приносит удачу и бонусные билеты'
                : 'Поделиться долькой или съесть самому?'}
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
                fontSize: 21,
                fontWeight: 800,
                letterSpacing: '-0.02em',
                color: 'var(--ink-primary)',
                lineHeight: 1.14,
              }}
            >
              НАЖМИ НА ДОЛЬКУ, ЧТОБЫ СЪЕСТЬ
            </h2>
            <p
              style={{
                margin: 0,
                fontSize: 13,
                fontWeight: 600,
                color: 'var(--ink-muted)',
              }}
            >
              Внутри долек прячутся счастливые косточки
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
              overflow: 'visible',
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
                  'radial-gradient(circle at 36% 30%, rgba(255,255,255,0.96) 0%, rgba(248,242,231,0.9) 64%, rgba(232,223,207,0.85) 100%)',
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

            {/* Golden Halo Pedestal glow when in Last-Slice Dilemma */}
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

            {/* First-Slice Onboarding Visual Cues on Slice #0 (top 12-o'clock wedge) */}
            {showFirstSliceCue && slices[0]?.status === 'active' && (
              <>
                {/* Concentric animated tap ripples centered on Slice #0 (144, 56) */}
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 144,
                    top: 56,
                    width: 66,
                    height: 66,
                    borderRadius: '50%',
                    border: '2px solid rgba(255, 107, 0, 0.62)',
                    pointerEvents: 'none',
                    zIndex: 12,
                    animation: 'firstTapRipple 1.85s ease-out infinite',
                  }}
                />
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 144,
                    top: 56,
                    width: 66,
                    height: 66,
                    borderRadius: '50%',
                    border: '2px solid rgba(255, 148, 41, 0.52)',
                    pointerEvents: 'none',
                    zIndex: 12,
                    animation: 'firstTapRipple 1.85s ease-out 0.65s infinite',
                  }}
                />
                {/* Gentle pulsing warm citrus ring framing Slice #0 */}
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: 144,
                    top: 56,
                    width: 84,
                    height: 84,
                    borderRadius: '50%',
                    border: '2.5px solid rgba(255, 107, 0, 0.72)',
                    boxShadow: '0 0 18px rgba(255, 107, 0, 0.36)',
                    pointerEvents: 'none',
                    zIndex: 13,
                    animation: 'firstSliceRingPulse 1.6s ease-in-out infinite',
                  }}
                />
                {/* Floating pill positioned cleanly beside/above Slice #0 */}
                <div
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: '50%',
                    marginLeft: 18,
                    padding: '4px 10px',
                    borderRadius: 999,
                    background:
                      'linear-gradient(135deg, #FF7A00 0%, #FF5500 100%)',
                    color: '#FFFFFF',
                    fontSize: 11,
                    fontWeight: 800,
                    letterSpacing: '0.03em',
                    whiteSpace: 'nowrap',
                    boxShadow:
                      '0 6px 14px rgba(255, 107, 0, 0.36), 0 0 0 2px rgba(255,255,255,0.9)',
                    pointerEvents: 'none',
                    zIndex: 32,
                    animation: 'cueFloat 1.5s ease-in-out infinite',
                  }}
                >
                  ТАПНИ ДОЛЬКУ 👇
                </div>
              </>
            )}

            {/* Slices in Circular Rosette (or non-clickable centered pedestal in dilemma mode) */}
            {slices.map((slice, index) => {
              if (slice.status === 'gone') return null;

              const isPedestalSlice = isLastSliceDilemma;
              const angleDeg = index * 36 - 90;
              const angleRad = (angleDeg * Math.PI) / 180;
              const radius = 78;
              const baseX = isPedestalSlice ? 0 : Math.cos(angleRad) * radius;
              const baseY = isPedestalSlice ? -4 : Math.sin(angleRad) * radius;
              const rot = isPedestalSlice ? -10 : angleDeg + 90;
              const baseScale = isPedestalSlice ? 1.48 : 1;

              // Beat 1 bite moves slice slightly toward plate center
              const biteX = isPedestalSlice ? 0 : baseX * 0.72;
              const biteY = isPedestalSlice ? -8 : baseY * 0.72;

              const isEating = slice.status === 'eating';
              const isSharing = slice.status === 'sharing';

              let transformStr = `translate(${baseX.toFixed(1)}px, ${baseY.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${baseScale})`;
              let opacity = 1;

              if (isSharing) {
                transformStr = `translate(${baseX.toFixed(1)}px, ${(baseY - 178).toFixed(1)}px) rotate(-14deg) scale(0.84)`;
                opacity = 0;
              }

              const spriteSrc = SLICE_SPRITES[slice.spriteIdx];
              const isBroken = brokenAssets[spriteSrc];
              const stageX = 144 + baseX;
              const stageY = 134 + baseY;

              const sharedStyle: React.CSSProperties = {
                position: 'absolute',
                left: '50%',
                top: '50%',
                width: 82,
                height: 82,
                marginLeft: -41,
                marginTop: -41,
                transform: transformStr,
                opacity,
                transition: isSharing
                  ? `transform ${SHARE_FLOAT_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${SHARE_FLOAT_MS - 50}ms ease`
                  : 'transform 380ms var(--ease-spring), opacity 260ms ease',
                zIndex: isEating ? 28 : isPedestalSlice ? 24 : 14,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                ...(isEating
                  ? {
                      animation: `sliceChomp ${BITE_DURATION_MS}ms cubic-bezier(0.22, 1, 0.36, 1) forwards`,
                      ['--tx' as string]: `${baseX.toFixed(1)}px`,
                      ['--ty' as string]: `${baseY.toFixed(1)}px`,
                      ['--tx-bite' as string]: `${biteX.toFixed(1)}px`,
                      ['--ty-bite' as string]: `${biteY.toFixed(1)}px`,
                      ['--rot' as string]: `${rot.toFixed(1)}deg`,
                      ['--base-scale' as string]: `${baseScale}`,
                    }
                  : {}),
              };

              const wedgeContent = !isBroken ? (
                <img
                  src={spriteSrc}
                  alt=""
                  draggable={false}
                  onError={() => markBroken(spriteSrc)}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    filter: isPedestalSlice
                      ? 'drop-shadow(0 14px 20px rgba(255, 107, 0, 0.28))'
                      : 'drop-shadow(0 6px 10px rgba(24, 24, 27, 0.16))',
                    pointerEvents: 'none',
                  }}
                />
              ) : (
                <FallbackSegmentSvg index={slice.spriteIdx} />
              );

              // CRITICAL: In dilemma mode, render centered last slice inside a non-clickable <div>
              // so dismissing native share sheet can never touch-through and eat the last slice.
              if (isPedestalSlice) {
                return (
                  <div
                    key={slice.id}
                    aria-hidden="true"
                    style={{
                      ...sharedStyle,
                      pointerEvents: 'none',
                    }}
                  >
                    {wedgeContent}
                  </div>
                );
              }

              const isDisabled =
                slice.status !== 'active' || busyShare || isRevealLocked;

              return (
                <button
                  key={slice.id}
                  type="button"
                  disabled={isDisabled}
                  aria-label={`Долька ${index + 1} — нажми, чтобы съесть`}
                  onClick={() => {
                    if (isDisabled) return;
                    handleEatSlice(slice.id, stageX, stageY, false);
                  }}
                  style={{
                    ...sharedStyle,
                    cursor: isDisabled ? 'default' : 'pointer',
                  }}
                >
                  {wedgeContent}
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
                  animation: 'dropletPop 480ms ease-out forwards',
                  ['--dx' as string]: `${d.dx}px`,
                  ['--dy' as string]: `${d.dy}px`,
                }}
              />
            ))}

            {/* BEAT 2: Center-Plate Hero Seed Showcase */}
            {activeReveal && activeReveal.stage === 'showcase' && (
              <div
                key={`showcase-${activeReveal.id}`}
                aria-live="polite"
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  transform: 'translate(-50%, -50%)',
                  zIndex: 45,
                  pointerEvents: 'none',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {activeReveal.rarity === 'none' ? (
                  <div
                    style={{
                      padding: '10px 16px',
                      borderRadius: 999,
                      background:
                        'linear-gradient(135deg, rgba(255, 252, 245, 0.98) 0%, rgba(255, 237, 213, 0.96) 100%)',
                      border: '1.5px solid rgba(255, 148, 41, 0.48)',
                      boxShadow:
                        '0 10px 26px rgba(255, 107, 0, 0.2), inset 0 1px 0 rgba(255,255,255,0.95)',
                      color: '#9A3412',
                      fontSize: 13.5,
                      fontWeight: 800,
                      whiteSpace: 'nowrap',
                      animation: 'noneBadgePulse 650ms ease-in-out both',
                    }}
                  >
                    Сочная! Без косточек
                  </div>
                ) : (
                  (() => {
                    const meta = SEED_META[activeReveal.rarity];
                    const isSilver = activeReveal.rarity === 'silver';
                    const isGold = activeReveal.rarity === 'gold';
                    const isLegendary = activeReveal.rarity === 'legendary';
                    return (
                      <div
                        style={{
                          position: 'relative',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 8,
                          animation:
                            'showcasePopIn 320ms cubic-bezier(0.22, 1, 0.36, 1) both',
                        }}
                      >
                        {/* Rarity Halo / Radiant Rays behind Medallion */}
                        {isSilver && (
                          <div
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              top: -18,
                              width: meta.medallionSize + 36,
                              height: meta.medallionSize + 36,
                              borderRadius: '50%',
                              background:
                                'radial-gradient(circle, rgba(226, 232, 240, 0.78) 0%, rgba(148, 163, 184, 0.32) 52%, transparent 72%)',
                              border: '1.5px solid rgba(203, 213, 225, 0.65)',
                              animation: 'haloPulse 1.2s ease-in-out infinite',
                            }}
                          />
                        )}
                        {isGold && (
                          <div
                            aria-hidden="true"
                            style={{
                              position: 'absolute',
                              top: -32,
                              width: meta.medallionSize + 64,
                              height: meta.medallionSize + 64,
                              borderRadius: '50%',
                              background:
                                'repeating-conic-gradient(from 0deg, rgba(255, 206, 68, 0.45) 0deg 14deg, transparent 14deg 30deg)',
                              WebkitMaskImage:
                                'radial-gradient(circle, rgba(0,0,0,0.95) 26%, transparent 72%)',
                              maskImage:
                                'radial-gradient(circle, rgba(0,0,0,0.95) 26%, transparent 72%)',
                              animation: 'raysSpin 5.5s linear infinite',
                            }}
                          />
                        )}
                        {isLegendary && (
                          <>
                            <div
                              aria-hidden="true"
                              style={{
                                position: 'absolute',
                                top: -38,
                                width: meta.medallionSize + 76,
                                height: meta.medallionSize + 76,
                                borderRadius: '50%',
                                background:
                                  'repeating-conic-gradient(from 0deg, rgba(255, 196, 61, 0.56) 0deg 12deg, rgba(255, 107, 0, 0.34) 12deg 20deg, rgba(167, 139, 250, 0.34) 20deg 28deg, transparent 28deg 36deg)',
                                WebkitMaskImage:
                                  'radial-gradient(circle, rgba(0,0,0,1) 28%, transparent 74%)',
                                maskImage:
                                  'radial-gradient(circle, rgba(0,0,0,1) 28%, transparent 74%)',
                                animation: 'raysSpin 4.2s linear infinite',
                              }}
                            />
                            <div
                              aria-hidden="true"
                              style={{
                                position: 'absolute',
                                top: -14,
                                width: meta.medallionSize + 28,
                                height: meta.medallionSize + 28,
                                borderRadius: '50%',
                                background:
                                  'radial-gradient(circle, rgba(255, 240, 196, 0.72) 0%, rgba(255, 138, 0, 0.28) 58%, transparent 76%)',
                                animation: 'haloPulse 1.1s ease-in-out infinite',
                              }}
                            />
                          </>
                        )}

                        {/* Ceramic Hero Medallion */}
                        <div
                          style={{
                            position: 'relative',
                            width: meta.medallionSize,
                            height: meta.medallionSize,
                            borderRadius: '50%',
                            background: isLegendary
                              ? 'radial-gradient(circle at 32% 28%, #FFFFFF 0%, #FFF5E0 62%, #FFE0B2 100%)'
                              : isGold
                                ? 'radial-gradient(circle at 32% 28%, #FFFFFF 0%, #FFFBEB 65%, #FEF08A 100%)'
                                : isSilver
                                  ? 'radial-gradient(circle at 32% 28%, #FFFFFF 0%, #F8FAFC 65%, #E2E8F0 100%)'
                                  : 'radial-gradient(circle at 32% 28%, #FFFFFF 0%, #FAF5EC 70%, #EFE5D5 100%)',
                            border: `2.5px solid ${meta.border}`,
                            boxShadow: `0 12px 28px ${meta.glow}, inset 0 2px 6px rgba(255,255,255,0.95)`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            zIndex: 2,
                          }}
                        >
                          <SeedIcon
                            rarity={activeReveal.rarity}
                            size={meta.iconSize}
                            broken={Boolean(brokenAssets[meta.assetUrl])}
                            onBroken={() => markBroken(meta.assetUrl)}
                          />
                        </div>

                        {/* Crisp Rarity Pill */}
                        <div
                          style={{
                            position: 'relative',
                            zIndex: 3,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                            padding: '5px 12px',
                            borderRadius: 999,
                            background: isLegendary
                              ? 'linear-gradient(135deg, #FF7A00 0%, #EA580C 100%)'
                              : isGold
                                ? 'linear-gradient(135deg, #F59E0B 0%, #D97706 100%)'
                                : isSilver
                                  ? 'linear-gradient(135deg, #64748B 0%, #475569 100%)'
                                  : 'rgba(255, 255, 255, 0.96)',
                            border:
                              meta.tickets > 0
                                ? '1.5px solid rgba(255, 255, 255, 0.88)'
                                : `1.5px solid ${meta.border}`,
                            color: meta.tickets > 0 ? '#FFFFFF' : meta.accent,
                            fontSize: 11.5,
                            fontWeight: 800,
                            letterSpacing: '0.03em',
                            whiteSpace: 'nowrap',
                            boxShadow:
                              meta.tickets > 0
                                ? `0 8px 20px ${meta.glow}`
                                : '0 6px 16px rgba(24, 24, 27, 0.12)',
                          }}
                        >
                          {meta.tickets > 0 && <TicketIcon size={13} />}
                          <span>{meta.pillText}</span>
                        </div>
                      </div>
                    );
                  })()
                )}
              </div>
            )}

            {/* BEAT 3: Center-Plate Medallion Shrinking & Gliding into Блюдце для косточек */}
            {flyingSeeds.map((fly) => {
              const meta = SEED_META[fly.rarity];
              return (
                <div
                  key={`fly-${fly.id}`}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    zIndex: 48,
                    pointerEvents: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    animation: `medallionFlyToSaucer ${FLY_DURATION_MS}ms cubic-bezier(0.32, 0.08, 0.24, 1) forwards`,
                    ['--fly-x' as string]: `${meta.saucerOffsetX}px`,
                    ['--fly-y' as string]: '228px',
                  }}
                >
                  <div
                    style={{
                      width: meta.medallionSize,
                      height: meta.medallionSize,
                      borderRadius: '50%',
                      background: '#FFFFFF',
                      border: `2.5px solid ${meta.border}`,
                      boxShadow: `0 10px 24px ${meta.glow}`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <SeedIcon
                      rarity={fly.rarity}
                      size={meta.iconSize}
                      broken={Boolean(brokenAssets[meta.assetUrl])}
                      onBroken={() => markBroken(meta.assetUrl)}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Live Status / Celebratory Share Banner (reserves height so dish never jumps) */}
          <div
            style={{
              minHeight: 34,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {lastSliceOutcome === 'shared' ? (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '6px 14px',
                  borderRadius: 999,
                  background:
                    'linear-gradient(135deg, rgba(31, 110, 67, 0.14) 0%, rgba(255, 196, 61, 0.22) 100%)',
                  border: '1.5px solid rgba(31, 110, 67, 0.35)',
                  color: 'var(--leaf-green)',
                  fontSize: 12,
                  fontWeight: 800,
                  letterSpacing: '0.02em',
                  boxShadow: '0 6px 16px rgba(31, 110, 67, 0.12)',
                  animation: 'bannerPop 280ms var(--ease-spring) both',
                }}
              >
                <TicketIcon size={14} />
                <span>ДОЛЬКА ОТПРАВЛЕНА ДРУГУ! +2 БИЛЕТА</span>
              </div>
            ) : (
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'var(--ink-muted)',
                  opacity: 0.86,
                  textAlign: 'center',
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
                      transform: isPulsing ? 'scale(1.1)' : 'scale(1)',
                      boxShadow: isPulsing ? `0 0 16px ${meta.glow}` : 'none',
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
            <TicketIcon size={15} />
            <span>
              +{ticketsFromFruit} {formatTicketsWord(ticketsFromFruit)} за этот
              мандарин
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
            className="tabular-nums"
            style={{
              fontSize: 12,
              fontWeight: 600,
              color: 'var(--ink-muted)',
              textAlign: 'center',
            }}
          >
            {lastSliceOutcome === 'shared'
              ? `Съедено долек: ${eatenCount} · Подарена: 1 · Всего билетов: ${stats.ticketsTotal}`
              : `Съедено долек: ${eatenCount} · Всего билетов: ${stats.ticketsTotal}`}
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
              disabled={busyShare || lastSliceOutcome !== null}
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
                opacity: lastSliceOutcome !== null ? 0.62 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
              }}
            >
              <span>
                {busyShare
                  ? 'Готовим дольку...'
                  : lastSliceOutcome === 'shared'
                    ? 'Долька отправлена!'
                    : 'Поделиться долькой'}
              </span>
              {!busyShare && lastSliceOutcome === null && (
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontSize: 12,
                    fontWeight: 800,
                    padding: '2px 8px',
                    borderRadius: 999,
                    backgroundColor: 'rgba(255, 255, 255, 0.22)',
                  }}
                >
                  <TicketIcon size={12} />
                  <span>+2 билета</span>
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={busyShare || lastSliceOutcome !== null}
              onClick={() => {
                if (busyShare || lastSliceOutcome !== null) return;
                const last = activeSlices[0];
                if (!last) return;
                handleEatSlice(last.id, 144, 130, true);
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
                opacity: lastSliceOutcome !== null ? 0.55 : 1,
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
        @keyframes firstSliceRingPulse {
          0%, 100% {
            transform: translate(-50%, -50%) scale(0.94);
            opacity: 0.72;
          }
          50% {
            transform: translate(-50%, -50%) scale(1.06);
            opacity: 1;
          }
        }
        @keyframes firstTapRipple {
          0% {
            transform: translate(-50%, -50%) scale(0.8);
            opacity: 0.78;
          }
          100% {
            transform: translate(-50%, -50%) scale(1.68);
            opacity: 0;
          }
        }
        @keyframes cueFloat {
          0%, 100% {
            transform: translateY(0);
          }
          50% {
            transform: translateY(-4px);
          }
        }
        @keyframes sliceChomp {
          0% {
            opacity: 1;
            transform: translate(var(--tx), var(--ty)) rotate(var(--rot)) scale(var(--base-scale));
          }
          36% {
            opacity: 1;
            transform: translate(var(--tx-bite), var(--ty-bite)) rotate(calc(var(--rot) + 6deg)) scale(1.24);
          }
          62% {
            opacity: 0.92;
            transform: translate(var(--tx-bite), var(--ty-bite)) rotate(calc(var(--rot) + 12deg)) scaleX(1.28) scaleY(0.82);
          }
          100% {
            opacity: 0;
            transform: translate(var(--tx-bite), var(--ty-bite)) rotate(calc(var(--rot) + 18deg)) scale(0.55);
          }
        }
        @keyframes showcasePopIn {
          0% {
            opacity: 0;
            transform: scale(0.58) translateY(8px);
          }
          68% {
            opacity: 1;
            transform: scale(1.06) translateY(0);
          }
          100% {
            opacity: 1;
            transform: scale(1) translateY(0);
          }
        }
        @keyframes noneBadgePulse {
          0% {
            opacity: 0;
            transform: scale(0.82);
          }
          28% {
            opacity: 1;
            transform: scale(1.04);
          }
          75% {
            opacity: 1;
            transform: scale(1);
          }
          100% {
            opacity: 0.92;
            transform: scale(0.98);
          }
        }
        @keyframes raysSpin {
          from {
            transform: rotate(0deg);
          }
          to {
            transform: rotate(360deg);
          }
        }
        @keyframes medallionFlyToSaucer {
          0% {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
          }
          24% {
            opacity: 1;
            transform: translate(calc(-50% + var(--fly-x) * 0.25), calc(-50% - 14px)) scale(0.92);
          }
          82% {
            opacity: 0.96;
            transform: translate(calc(-50% + var(--fly-x)), calc(-50% + var(--fly-y))) scale(0.48);
          }
          100% {
            opacity: 0;
            transform: translate(calc(-50% + var(--fly-x)), calc(-50% + var(--fly-y) + 8px)) scale(0.45);
          }
        }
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

const TicketIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    style={{ flexShrink: 0 }}
  >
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
);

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
