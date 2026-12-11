import React, { useEffect, useRef, useState } from 'react';
import type { GamePhase, UserStats } from '../types/game';

function getGameplayStepIndex(phase: GamePhase, prankOpen: boolean): number | null {
  if (prankOpen) return null;
  switch (phase) {
    case 'IDLE_STEM':
    case 'PEELING_SPIRAL':
      return 0;
    case 'PLUCKING_ALBEDO':
      return 1;
    case 'REVEAL_LOOT':
      return 2;
    case 'SHARE_SLICES':
      return 3;
    default:
      return null;
  }
}

export interface TopChromeProps {
  phase: GamePhase;
  prankOpen: boolean;
  muted: boolean;
  stats: UserStats;
  onToggleMute: () => void;
  onLeftAction: () => void;
  onDemoInboundSlice: () => void;
  onDemoInboundPrank: () => void;
  onRestart: () => void;
}

export const TopChrome: React.FC<TopChromeProps> = ({
  phase,
  prankOpen,
  muted,
  stats,
  onToggleMute,
  onLeftAction,
  onDemoInboundSlice,
  onDemoInboundPrank,
  onRestart,
}) => {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [ticketPulse, setTicketPulse] = useState(false);
  const prevTicketsRef = useRef(stats.ticketsTotal);

  useEffect(() => {
    if (stats.ticketsTotal > prevTicketsRef.current) {
      setTicketPulse(true);
      const t = window.setTimeout(() => setTicketPulse(false), 480);
      prevTicketsRef.current = stats.ticketsTotal;
      return () => window.clearTimeout(t);
    }
    prevTicketsRef.current = stats.ticketsTotal;
  }, [stats.ticketsTotal]);

  useEffect(() => {
    if (!drawerOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [drawerOpen]);

  const isBackMode =
    prankOpen || phase === 'INBOUND_SLICE' || phase === 'INBOUND_PRANK';
  const stepIndex = getGameplayStepIndex(phase, prankOpen);
  const title =
    prankOpen
      ? 'Пшикнуть корочкой'
      : phase === 'PLUCKING_ALBEDO'
        ? 'До глянца'
        : 'Мандарин MAX';

  return (
    <>
      <header
        style={{
          position: 'relative',
          zIndex: 30,
          display: 'grid',
          gridTemplateColumns: '1fr auto 1fr',
          alignItems: 'center',
          height: 52,
          paddingLeft: 8,
          paddingRight: 8,
          borderBottom: '1px solid var(--surface-border)',
          backgroundColor: 'transparent',
          flexShrink: 0,
        }}
      >
        {/* Left: Close (×) or Back (←) */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-start' }}>
          <button
            type="button"
            onClick={onLeftAction}
            aria-label={isBackMode ? 'Назад' : 'Закрыть'}
            style={{
              width: 40,
              height: 40,
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ink-primary)',
              transition: 'background-color 150ms ease, transform 120ms ease',
            }}
          >
            {isBackMode ? (
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M15 18l-6-6 6-6"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M6 6l12 12M18 6L6 18"
                  stroke="currentColor"
                  strokeWidth="2.1"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </button>
        </div>

        {/* Center Title + Subtle 4-Step Journey Progress Indicator */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            minWidth: 0,
            userSelect: 'none',
          }}
        >
          <div
            style={{
              textAlign: 'center',
              fontSize: 16,
              fontWeight: 700,
              lineHeight: 1.15,
              letterSpacing: '-0.01em',
              color: 'var(--ink-primary)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {title}
          </div>
          {stepIndex !== null && (
            <div
              aria-label={`Шаг ${stepIndex + 1} из 4`}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                marginTop: 4,
              }}
            >
              {[0, 1, 2, 3].map((idx) => {
                const isActive = idx === stepIndex;
                const isPast = idx < stepIndex;
                return (
                  <span
                    key={idx}
                    style={{
                      display: 'inline-block',
                      height: 3.5,
                      width: isActive ? 16 : 4,
                      borderRadius: 999,
                      backgroundColor: isActive
                        ? '#FF6B00'
                        : isPast
                          ? 'rgba(255, 107, 0, 0.36)'
                          : 'rgba(24, 24, 27, 0.16)',
                      transition: 'width 260ms var(--ease-spring), background-color 220ms ease',
                    }}
                  />
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Compact Ticket Counter Pill + Speaker Toggle + Menu (⋮) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: 2,
          }}
        >
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label={`Билетов в розыгрыше: ${stats.ticketsTotal}`}
            title="Твои билеты"
            style={{
              height: 28,
              padding: '0 8px',
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 4,
              backgroundColor: ticketPulse
                ? 'rgba(255, 107, 0, 0.2)'
                : 'rgba(255, 107, 0, 0.1)',
              border: '1px solid rgba(255, 107, 0, 0.22)',
              color: 'var(--citrus-signal)',
              fontSize: 12,
              fontWeight: 800,
              marginRight: 2,
              animation: ticketPulse ? 'ticketBounce 460ms var(--ease-spring)' : 'none',
              transition: 'background-color 200ms ease',
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true">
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
            <span className="tabular-nums">{stats.ticketsTotal}</span>
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={muted ? 'Включить звук' : 'Выключить звук'}
            title={muted ? 'Звук выкл.' : 'Звук вкл.'}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: muted ? 'var(--ink-muted)' : 'var(--ink-primary)',
              backgroundColor: muted ? 'transparent' : 'rgba(24, 24, 27, 0.04)',
              transition: 'background-color 150ms ease, color 150ms ease',
            }}
          >
            {muted ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M11 5L6 9H3v6h3l5 4V5z"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
                <path
                  d="M16 9l5 6M21 9l-5 6"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M11 5L6 9H3v6h3l5 4V5z"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinejoin="round"
                />
                <path
                  d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
              </svg>
            )}
          </button>

          <button
            type="button"
            onClick={() => setDrawerOpen((prev) => !prev)}
            aria-label="Статистика и меню"
            aria-expanded={drawerOpen}
            style={{
              width: 34,
              height: 34,
              borderRadius: 999,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--ink-primary)',
            }}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="12" cy="5.5" r="1.65" />
              <circle cx="12" cy="12" r="1.65" />
              <circle cx="12" cy="18.5" r="1.65" />
            </svg>
          </button>
        </div>
      </header>

      {/* Sleek Stats & Reviewer Drawer */}
      {drawerOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Статистика и демо-режимы"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 70,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'flex-start',
            backgroundColor: 'rgba(24, 24, 27, 0.34)',
            backdropFilter: 'blur(3px)',
            WebkitBackdropFilter: 'blur(3px)',
          }}
          onClick={() => setDrawerOpen(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 'var(--phone-max-width)',
              marginTop: 'calc(var(--safe-top) + 56px)',
              marginLeft: 12,
              marginRight: 12,
              backgroundColor: 'var(--bg-paper)',
              borderRadius: 24,
              border: '1px solid var(--ruler-line)',
              boxShadow: '0 24px 48px rgba(24, 24, 27, 0.18)',
              padding: '18px 18px 20px',
              animation: 'topDrawerIn 200ms var(--ease-spring) both',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 14,
              }}
            >
              <div>
                <div
                  style={{
                    fontSize: 15,
                    fontWeight: 800,
                    color: 'var(--ink-primary)',
                    letterSpacing: '-0.01em',
                  }}
                >
                  Твои мандарины 2027
                </div>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
                  Прогресс розыгрыша и быстрый просмотр
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Закрыть панель"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: 999,
                  backgroundColor: 'rgba(24, 24, 27, 0.06)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 16,
                  fontWeight: 700,
                }}
              >
                ✕
              </button>
            </div>

            {/* Stats Grid */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(2, 1fr)',
                gap: 8,
                marginBottom: 14,
              }}
            >
              <StatTile
                label="Билеты"
                value={stats.ticketsTotal}
                accent="var(--citrus-primary)"
              />
              <StatTile
                label="Попытки"
                value={stats.attemptsLeft}
                accent="var(--max-cobalt)"
              />
              <StatTile label="Очищено" value={stats.mandarinsPeeled} />
              <StatTile label="Идеальные спирали" value={stats.perfectSpirals} />
              <div style={{ gridColumn: '1 / -1' }}>
                <StatTile
                  label="Хирург"
                  value={stats.surgeonsCount}
                  subtitle="100% глянец без ворсинок"
                  accent="var(--leaf-green)"
                  horizontal
                />
              </div>
            </div>

            <div
              style={{
                height: 1,
                backgroundColor: 'var(--ruler-line)',
                margin: '12px 0',
              }}
            />

            {/* Quick Reviewer / Demo Actions */}
            <div
              style={{
                fontSize: 11,
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.06em',
                color: 'var(--ink-muted)',
                marginBottom: 8,
              }}
            >
              Режим проверки и навигация
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  onDemoInboundSlice();
                }}
                style={drawerButtonStyle('secondary')}
              >
                <span>🍊</span>
                <span>Превью: Входящая долька</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  onDemoInboundPrank();
                }}
                style={drawerButtonStyle('secondary')}
              >
                <span>💦</span>
                <span>Превью: Входящий пшик</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  onRestart();
                }}
                style={drawerButtonStyle('primary')}
              >
                <span>↺</span>
                <span>Начать сначала</span>
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        @keyframes topDrawerIn {
          from {
            opacity: 0;
            transform: translateY(-8px) scale(0.98);
          }
          to {
            opacity: 1;
            transform: translateY(0) scale(1);
          }
        }
        @keyframes ticketBounce {
          0% {
            transform: scale(1);
          }
          38% {
            transform: scale(1.24);
          }
          72% {
            transform: scale(0.94);
          }
          100% {
            transform: scale(1);
          }
        }
      `}</style>
    </>
  );
};

interface StatTileProps {
  label: string;
  value: number;
  subtitle?: string;
  accent?: string;
  horizontal?: boolean;
}

const StatTile: React.FC<StatTileProps> = ({
  label,
  value,
  subtitle,
  accent = 'var(--ink-primary)',
  horizontal = false,
}) => (
  <div
    style={{
      backgroundColor: '#FFFFFF',
      border: '1px solid var(--ruler-line)',
      borderRadius: 14,
      padding: horizontal ? '10px 14px' : '10px 12px',
      display: 'flex',
      flexDirection: horizontal ? 'row' : 'column',
      alignItems: horizontal ? 'center' : 'flex-start',
      justifyContent: horizontal ? 'space-between' : 'flex-start',
      gap: 4,
    }}
  >
    <div>
      <div style={{ fontSize: 12, color: 'var(--ink-muted)', fontWeight: 600 }}>
        {label}
      </div>
      {subtitle && (
        <div style={{ fontSize: 11, color: 'var(--ink-muted)', opacity: 0.8 }}>
          {subtitle}
        </div>
      )}
    </div>
    <div
      className="tabular-nums"
      style={{
        fontSize: 22,
        fontWeight: 800,
        lineHeight: 1.1,
        color: accent,
      }}
    >
      {value}
    </div>
  </div>
);

function drawerButtonStyle(variant: 'primary' | 'secondary'): React.CSSProperties {
  if (variant === 'primary') {
    return {
      width: '100%',
      height: 44,
      borderRadius: 999,
      backgroundColor: 'var(--citrus-primary)',
      color: '#FFFFFF',
      fontSize: 14,
      fontWeight: 700,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
    };
  }
  return {
    width: '100%',
    height: 42,
    borderRadius: 999,
    backgroundColor: 'var(--bg-ceramic)',
    border: '1px solid var(--ruler-line)',
    color: 'var(--ink-primary)',
    fontSize: 14,
    fontWeight: 600,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  };
}

export default TopChrome;
