import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from './api/apiClient';
import { soundEngine } from './audio/soundEngine';
import * as maxBridge from './bridge/maxBridge';
import InboundScreens from './components/InboundScreens';
import PhaseAlbedo from './components/PhaseAlbedo';
import PhaseIdleAndPeel from './components/PhaseIdleAndPeel';
import PhaseReveal from './components/PhaseReveal';
import PhaseShareSlices from './components/PhaseShareSlices';
import PrankOverlay from './components/PrankOverlay';
import TopChrome from './components/TopChrome';
import { ASSET_URLS, preloadImages } from './engine/sceneLayout';
import type { GamePhase, SessionResult, UserStats } from './types/game';

interface RouteResolution {
  phase: GamePhase;
  code: string;
}

function resolveStartRoute(startParam: string | null): RouteResolution {
  if (startParam && startParam.startsWith('d') && startParam.length >= 2) {
    return { phase: 'INBOUND_SLICE', code: startParam.slice(1) };
  }
  if (startParam && startParam.startsWith('p') && startParam.length >= 2) {
    return { phase: 'INBOUND_PRANK', code: startParam.slice(1) };
  }
  return { phase: 'IDLE_STEM', code: '' };
}

const INITIAL_STATS: UserStats = {
  attemptsLeft: 3,
  ticketsTotal: 0,
  mandarinsPeeled: 0,
  slicesShared: 0,
  slicesEaten: 0,
  perfectSpirals: 0,
  surgeonsCount: 0,
};

const BOKEH_MOTES = [
  { left: '8%', top: '12%', size: 18, dur: '6.8s', delay: '0s', dx: '8px', dy: '-14px' },
  { left: '84%', top: '15%', size: 22, dur: '7.6s', delay: '-2.1s', dx: '-10px', dy: '-12px' },
  { left: '14%', top: '76%', size: 16, dur: '8.2s', delay: '-1.2s', dx: '10px', dy: '-16px' },
  { left: '86%', top: '72%', size: 24, dur: '7.1s', delay: '-3.4s', dx: '-8px', dy: '-14px' },
  { left: '91%', top: '42%', size: 14, dur: '6.4s', delay: '-0.8s', dx: '-6px', dy: '-10px' },
  { left: '6%', top: '46%', size: 15, dur: '7.9s', delay: '-4.0s', dx: '7px', dy: '-12px' },
] as const;

export default function App() {
  const initialRoute = resolveStartRoute(maxBridge.getStartParam());

  const [phase, setPhase] = useState<GamePhase>(initialRoute.phase);
  const [inboundCode, setInboundCode] = useState<string>(initialRoute.code);
  const [prankOpen, setPrankOpen] = useState(false);
  const [muted, setMuted] = useState<boolean>(() => soundEngine.isMuted());
  const [stats, setStats] = useState<UserStats>(INITIAL_STATS);
  const [sessionResult, setSessionResult] = useState<SessionResult | null>(null);
  const [cycleKey, setCycleKey] = useState(0);
  const [completingSession, setCompletingSession] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [tableBgBroken, setTableBgBroken] = useState(false);

  const tableBgHref =
    typeof document !== 'undefined'
      ? new URL(ASSET_URLS.bgNewYearTable, document.baseURI).href
      : ASSET_URLS.bgNewYearTable;

  const userName = maxBridge.getUserName();
  const peelResultRef = useRef<{ idealSpiral: boolean; durationMs: number }>({
    idealSpiral: false,
    durationMs: 0,
  });
  const audioUnlockedRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2600);
  }, []);

  const unlockAudioSync = useCallback(() => {
    if (!audioUnlockedRef.current) {
      audioUnlockedRef.current = true;
      soundEngine.unlock();
    }
  }, []);

  useEffect(() => {
    maxBridge.ready();
    maxBridge.registerToastHandler(showToast);
    void soundEngine.preload();
    void preloadImages(Object.values(ASSET_URLS)).catch(() => {
      // Individual components render crisp vector fallbacks while assets load
    });

    void apiClient
      .getStats()
      .then((loaded) => setStats(loaded))
      .catch(() => undefined);

    void maxBridge.deviceStorageGet('mandarin_max_muted').then((val) => {
      if (val === '1' || val === '0') {
        const nextMuted = val === '1';
        soundEngine.setMuted(nextMuted);
        setMuted(nextMuted);
      }
    });

    const handlePopState = () => {
      const next = resolveStartRoute(maxBridge.getStartParam());
      setPrankOpen(false);
      setPhase(next.phase);
      setInboundCode(next.code);
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      maxBridge.registerToastHandler(null);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [showToast]);

  const handleToggleMute = useCallback(() => {
    unlockAudioSync();
    const next = !muted;
    soundEngine.setMuted(next);
    setMuted(next);
    void maxBridge.deviceStorageSet('mandarin_max_muted', next ? '1' : '0');
    maxBridge.hapticSelection();
  }, [muted, unlockAudioSync]);

  const handleRestartToIdle = useCallback(() => {
    setPrankOpen(false);
    setSessionResult(null);
    peelResultRef.current = { idealSpiral: false, durationMs: 0 };
    setCycleKey((k) => k + 1);
    setPhase('IDLE_STEM');
  }, []);

  const handleLeftAction = useCallback(() => {
    unlockAudioSync();
    if (prankOpen) {
      setPrankOpen(false);
      return;
    }
    if (phase === 'INBOUND_SLICE' || phase === 'INBOUND_PRANK') {
      handleRestartToIdle();
      return;
    }
    if (phase !== 'IDLE_STEM') {
      handleRestartToIdle();
      return;
    }
    showToast('Потискай мандарин и сорви веточку');
  }, [handleRestartToIdle, phase, prankOpen, showToast, unlockAudioSync]);

  const handleStemSnapped = useCallback(() => {
    setPhase('PEELING_SPIRAL');
  }, []);

  const handlePeelComplete = useCallback(
    (result: { idealSpiral: boolean; durationMs: number }) => {
      peelResultRef.current = result;
      setPhase('PLUCKING_ALBEDO');
    },
    [],
  );

  const handleAlbedoComplete = useCallback(
    async (albedo: {
      perfection100: boolean;
      skipped: boolean;
      durationMs: number;
      mode: 'timed' | 'zen';
    }) => {
      if (completingSession) return;
      setCompletingSession(true);
      try {
        const totalDurationMs =
          peelResultRef.current.durationMs + albedo.durationMs;
        const completed = await apiClient.completeSession({
          durationMs: totalDurationMs,
          idealSpiral: peelResultRef.current.idealSpiral,
          perfection100: albedo.perfection100,
          albedoDurationMs: albedo.durationMs,
        });
        setSessionResult(completed);
        const refreshed = await apiClient.getStats().catch(() => null);
        if (refreshed) {
          setStats(refreshed);
        } else {
          setStats((prev) => ({
            ...prev,
            ticketsTotal: completed.ticketsTotal,
          }));
        }
        setPhase('REVEAL_LOOT');
      } catch {
        showToast('Не удалось сохранить результат — попробуй ещё раз');
      } finally {
        setCompletingSession(false);
      }
    },
    [completingSession, showToast],
  );

  const handleClaimTicket = useCallback(() => {
    setPhase('SHARE_SLICES');
  }, []);

  const handleDemoInboundSlice = useCallback(() => {
    setPrankOpen(false);
    setInboundCode('DemoSlc1');
    setPhase('INBOUND_SLICE');
  }, []);

  const handleDemoInboundPrank = useCallback(() => {
    setPrankOpen(false);
    setInboundCode('DemoPrk1');
    setPhase('INBOUND_PRANK');
  }, []);

  return (
    <div className="app-backdrop">
      <main
        className="app-shell"
        data-theme={phase === 'PLUCKING_ALBEDO' ? 'ceramic' : 'paper'}
        onPointerDownCapture={unlockAudioSync}
      >
        {/* Full-bleed New Year Linen Tablecloth + Luminous Center Veil + Golden Bokeh */}
        <div className="festive-backdrop" aria-hidden="true">
          {!tableBgBroken && (
            <img
              src={tableBgHref}
              alt=""
              draggable={false}
              className="festive-backdrop-img"
              onError={() => setTableBgBroken(true)}
            />
          )}
          <div className="festive-backdrop-veil" />
          {BOKEH_MOTES.map((mote, i) => (
            <span
              key={i}
              className="festive-bokeh-mote"
              style={{
                left: mote.left,
                top: mote.top,
                width: mote.size,
                height: mote.size,
                ['--bokeh-dur' as string]: mote.dur,
                ['--bokeh-delay' as string]: mote.delay,
                ['--bokeh-dx' as string]: mote.dx,
                ['--bokeh-dy' as string]: mote.dy,
              }}
            />
          ))}
        </div>

        <TopChrome
          phase={phase}
          prankOpen={prankOpen}
          muted={muted}
          stats={stats}
          onToggleMute={handleToggleMute}
          onLeftAction={handleLeftAction}
          onDemoInboundSlice={handleDemoInboundSlice}
          onDemoInboundPrank={handleDemoInboundPrank}
          onRestart={handleRestartToIdle}
        />

        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            position: 'relative',
            minHeight: 0,
          }}
        >
          {(phase === 'IDLE_STEM' || phase === 'PEELING_SPIRAL') && (
            <PhaseIdleAndPeel
              key={`peel-${cycleKey}`}
              phase={phase}
              onStemSnapped={handleStemSnapped}
              onPeelComplete={handlePeelComplete}
            />
          )}

          {phase === 'PLUCKING_ALBEDO' && (
            <PhaseAlbedo
              key={`albedo-${cycleKey}`}
              onAlbedoComplete={(res) => void handleAlbedoComplete(res)}
            />
          )}

          {phase === 'REVEAL_LOOT' && sessionResult && (
            <PhaseReveal
              result={sessionResult}
              onClaimTicket={handleClaimTicket}
            />
          )}

          {phase === 'SHARE_SLICES' && sessionResult && (
            <PhaseShareSlices
              result={sessionResult}
              stats={stats}
              userName={userName}
              onStatsUpdated={setStats}
              onOpenPrank={() => setPrankOpen(true)}
              onPeelAnother={handleRestartToIdle}
            />
          )}

          {(phase === 'INBOUND_SLICE' || phase === 'INBOUND_PRANK') && (
            <InboundScreens
              mode={phase}
              code={inboundCode}
              onStartOwnMandarin={handleRestartToIdle}
              onPrankBack={() => setPrankOpen(true)}
              onStatsUpdated={setStats}
            />
          )}

          <PrankOverlay
            open={prankOpen}
            sessionId={sessionResult?.sessionId}
            onClose={() => setPrankOpen(false)}
            onPrankSent={() => showToast('Пшик готов к отправке в MAX!')}
          />
        </div>

        {/* Non-intrusive Top Toast Pill (does not overlap bottom CTAs) */}
        {toastMessage && (
          <div
            role="status"
            aria-live="polite"
            style={{
              position: 'fixed',
              left: '50%',
              top: 'calc(var(--safe-top) + 10px)',
              transform: 'translateX(-50%)',
              zIndex: 90,
              maxWidth: 'calc(min(100vw, var(--phone-max-width)) - 32px)',
              padding: '8px 16px',
              borderRadius: 999,
              backgroundColor: 'rgba(24, 24, 27, 0.9)',
              color: '#FAF6EE',
              fontSize: 12.5,
              fontWeight: 600,
              boxShadow: '0 12px 28px rgba(24, 24, 27, 0.22)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              pointerEvents: 'none',
            }}
          >
            {toastMessage}
          </div>
        )}
      </main>
    </div>
  );
}
