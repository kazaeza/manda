import React, { useCallback, useEffect, useRef, useState } from 'react';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
import type { PhaseRevealProps } from '../types/game';

const SLICE_SPRITES = [
  ASSET_URLS.sliceRegular1,
  ASSET_URLS.sliceRegular2,
  ASSET_URLS.sliceRegular3,
] as const;

function formatSeedsBadge(seedsCount: number): string {
  if (seedsCount === 0) {
    return '0 КОСТОЧЕК!';
  }
  const mod10 = seedsCount % 10;
  const mod100 = seedsCount % 100;
  if (mod10 === 1 && mod100 !== 11) {
    return `${seedsCount} КОСТОЧКА`;
  }
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${seedsCount} КОСТОЧКИ`;
  }
  return `${seedsCount} КОСТОЧЕК`;
}

export const PhaseReveal: React.FC<PhaseRevealProps> = ({
  result,
  onClaimTicket,
}) => {
  const [bloomed, setBloomed] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [brokenAssets, setBrokenAssets] = useState<Record<string, boolean>>({});
  const claimingRef = useRef(false);
  const claimTimerRef = useRef<number | null>(null);

  useEffect(() => {
    soundEngine.playRevealBloom();
    maxBridge.hapticNotification('success');
    // Frame 0 shows intact mandarin_gloss_100.webp at center; 40ms later cross-fade & flower-split!
    const splitTimer = window.setTimeout(() => {
      setBloomed(true);
    }, 40);

    return () => {
      window.clearTimeout(splitTimer);
      if (claimTimerRef.current !== null) {
        window.clearTimeout(claimTimerRef.current);
        claimTimerRef.current = null;
      }
    };
  }, []);

  const handleClaim = useCallback(() => {
    if (claimingRef.current) return;
    claimingRef.current = true;
    setClaiming(true);

    maxBridge.hapticImpact('medium');
    soundEngine.playTicketChime();

    claimTimerRef.current = window.setTimeout(() => {
      claimTimerRef.current = null;
      onClaimTicket();
    }, 360);
  }, [onClaimTicket]);

  const markBroken = (key: string) => {
    setBrokenAssets((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  const seedsZero = result.seedsCount === 0;
  const seedBadgeText = formatSeedsBadge(result.seedsCount);

  return (
    <section
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        padding: '12px 20px 24px',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Top skill chips (if earned) */}
      <div
        style={{
          minHeight: 28,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          flexWrap: 'wrap',
          opacity: claiming ? 0 : 1,
          transition: 'opacity 240ms ease',
        }}
      >
        {result.idealSpiral && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 800,
              letterSpacing: '0.04em',
              padding: '4px 10px',
              borderRadius: 999,
              backgroundColor: 'rgba(36, 99, 235, 0.1)',
              color: 'var(--max-cobalt)',
            }}
          >
            ИДЕАЛЬНАЯ СПИРАЛЬ
          </span>
        )}
        {result.perfection100 && (
          <span
            style={{
              fontSize: 11,
              fontWeight: 800,
              letterSpacing: '0.04em',
              padding: '4px 10px',
              borderRadius: 999,
              backgroundColor: 'rgba(31, 110, 67, 0.11)',
              color: 'var(--leaf-green)',
            }}
          >
            100% ГЛЯНЕЦ · ХИРУРГ
          </span>
        )}
      </div>

      {/* Hero Stage: Intact Gloss Fruit Split -> Radial Bloom of 10 Photorealistic Slices */}
      <div
        style={{
          position: 'relative',
          width: 300,
          height: 290,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        {/* Warm studio ambient shadow */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '57%',
            width: 224,
            height: 70,
            transform: 'translate(-50%, -50%)',
            borderRadius: '50%',
            background:
              'radial-gradient(ellipse at center, rgba(24,24,27,0.16) 0%, rgba(24,24,27,0.05) 55%, rgba(24,24,27,0) 76%)',
            pointerEvents: 'none',
          }}
        />

        {/* Golden aura behind fruit when Golden Slice is present */}
        {result.hasGoldenSlice && (
          <div
            style={{
              position: 'absolute',
              left: '50%',
              top: '44%',
              width: 240,
              height: 240,
              transform: claiming
                ? 'translate(-50%, -50%) scale(1.18)'
                : bloomed
                  ? 'translate(-50%, -50%) scale(1)'
                  : 'translate(-50%, -50%) scale(0.7)',
              borderRadius: '50%',
              background:
                'radial-gradient(circle, rgba(255, 196, 61, 0.34) 0%, rgba(255, 145, 0, 0.12) 48%, rgba(255, 145, 0, 0) 74%)',
              opacity: claiming ? 0 : bloomed ? 1 : 0,
              transition: 'transform 450ms var(--ease-spring), opacity 320ms ease',
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Frame 0 intact glossy mandarin from Phase 2 that splits open into the 10 slices */}
        {!brokenAssets[ASSET_URLS.gloss100] && (
          <img
            src={ASSET_URLS.gloss100}
            alt=""
            draggable={false}
            onError={() => markBroken(ASSET_URLS.gloss100)}
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              width: 214,
              height: 214,
              objectFit: 'contain',
              transform: bloomed
                ? 'translate(-50%, -50%) scale(1.08)'
                : 'translate(-50%, -50%) scale(1)',
              opacity: bloomed ? 0 : 1,
              transition: 'opacity 260ms ease-out, transform 260ms ease-out',
              pointerEvents: 'none',
              zIndex: 18,
            }}
          />
        )}

        {/* Radial bloom of 10 photorealistic mandarin slices (0 -> 44px, staggered 16ms) */}
        <div
          style={{
            position: 'relative',
            width: 220,
            height: 220,
            transform: 'translateY(-4px)',
          }}
        >
          {Array.from({ length: 10 }, (_, index) => {
            const angleDeg = index * 36 - 90;
            const angleRad = (angleDeg * Math.PI) / 180;
            const radius = bloomed ? 44 : 0;
            const flowerX = Math.cos(angleRad) * radius;
            const flowerY = Math.sin(angleRad) * radius * 0.82;
            const flowerRot = index * 36;

            // Slightly pre-shift toward Phase 4 horseshoe coords during claim handoff
            const t = index / 9;
            const hsAngleDeg = 142 + t * (398 - 142);
            const hsAngleRad = (hsAngleDeg * Math.PI) / 180;
            const hsX = Math.cos(hsAngleRad) * 94;
            const hsY = Math.sin(hsAngleRad) * 74 - 8;
            const hsRot = (hsAngleDeg + 90) * 0.35;

            const dx = claiming ? flowerX * 0.72 + hsX * 0.28 : flowerX;
            const dy = claiming ? flowerY * 0.72 + hsY * 0.28 : flowerY;
            const rot = claiming ? flowerRot * 0.75 + hsRot * 0.25 : flowerRot;

            const spriteSrc = SLICE_SPRITES[index % SLICE_SPRITES.length];
            const isBroken = brokenAssets[spriteSrc];

            return (
              <div
                key={index}
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 90,
                  height: 90,
                  transform: `translate(-50%, -50%) translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${bloomed ? 1 : 0.72})`,
                  transition: claiming
                    ? 'transform 340ms cubic-bezier(0.22, 1, 0.36, 1)'
                    : `transform 460ms var(--ease-spring) ${index * 16}ms, opacity 280ms ease ${index * 16}ms`,
                  opacity: bloomed ? 1 : 0,
                  zIndex: Math.round(10 + Math.sin(angleRad) * 6),
                  pointerEvents: 'none',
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
                      filter: 'drop-shadow(0 6px 10px rgba(24, 24, 27, 0.14))',
                    }}
                  />
                ) : (
                  <FallbackSliceSvg index={index} />
                )}
              </div>
            );
          })}
        </div>

        {/* Resting detached stem in bottom-left */}
        <div
          style={{
            position: 'absolute',
            left: 16,
            bottom: 18,
            width: 82,
            height: 82,
            transform: claiming
              ? 'rotate(-20deg) translateY(10px) scale(0.86)'
              : bloomed
                ? 'rotate(-14deg) scale(1)'
                : 'rotate(-26deg) scale(0.7)',
            opacity: claiming ? 0 : bloomed ? 1 : 0,
            transition: claiming
              ? 'transform 260ms ease, opacity 240ms ease'
              : 'transform 520ms var(--ease-spring) 120ms, opacity 400ms ease 120ms',
            pointerEvents: 'none',
            zIndex: 22,
          }}
        >
          {!brokenAssets[ASSET_URLS.stemWithLeaves] ? (
            <img
              src={ASSET_URLS.stemWithLeaves}
              alt=""
              draggable={false}
              onError={() => markBroken(ASSET_URLS.stemWithLeaves)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                filter: 'drop-shadow(0 6px 10px rgba(24, 24, 27, 0.18))',
              }}
            />
          ) : (
            <FallbackStemSvg />
          )}
        </div>

        {/* Resting torn peel curl in bottom-right */}
        <div
          style={{
            position: 'absolute',
            right: 12,
            bottom: 14,
            width: 96,
            height: 96,
            transform: claiming
              ? 'rotate(24deg) translateY(10px) scale(0.86)'
              : bloomed
                ? 'rotate(18deg) scale(1)'
                : 'rotate(36deg) scale(0.7)',
            opacity: claiming ? 0 : bloomed ? 1 : 0,
            transition: claiming
              ? 'transform 260ms ease, opacity 240ms ease'
              : 'transform 540ms var(--ease-spring) 150ms, opacity 400ms ease 150ms',
            pointerEvents: 'none',
            zIndex: 22,
          }}
        >
          {!brokenAssets[ASSET_URLS.peelBentPrank] ? (
            <img
              src={ASSET_URLS.peelBentPrank}
              alt=""
              draggable={false}
              onError={() => markBroken(ASSET_URLS.peelBentPrank)}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'contain',
                filter: 'drop-shadow(0 8px 12px rgba(24, 24, 27, 0.16))',
              }}
            />
          ) : (
            <FallbackPeelCurlSvg />
          )}
        </div>

        {/* Levitating Golden Slice -> arcs up to top-right Ticket Counter on Claim */}
        {result.hasGoldenSlice && (
          <button
            type="button"
            disabled={claiming}
            onClick={handleClaim}
            aria-label="Золотая долька — забрать билет"
            style={{
              position: 'absolute',
              left: '50%',
              top: 12,
              width: 126,
              height: 126,
              transform: claiming
                ? 'translate(-50%, 0) translate(105px, -280px) scale(0.24)'
                : bloomed
                  ? 'translate(-50%, 0) scale(1)'
                  : 'translate(-50%, 54px) scale(0.45)',
              opacity: claiming ? 0 : bloomed ? 1 : 0,
              transition: claiming
                ? 'transform 400ms cubic-bezier(0.22, 1, 0.36, 1), opacity 400ms ease-in'
                : 'transform 620ms var(--ease-spring) 160ms, opacity 420ms ease 160ms',
              zIndex: 30,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <div
              style={{
                width: '100%',
                height: '100%',
                animation: claiming ? 'none' : 'goldenFloat 2.8s ease-in-out infinite',
                filter:
                  'drop-shadow(0 0 18px rgba(255, 194, 52, 0.72)) drop-shadow(0 12px 18px rgba(217, 119, 6, 0.28))',
              }}
            >
              {!brokenAssets[ASSET_URLS.sliceGolden] ? (
                <img
                  src={ASSET_URLS.sliceGolden}
                  alt="Золотая долька"
                  draggable={false}
                  onError={() => markBroken(ASSET_URLS.sliceGolden)}
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                />
              ) : (
                <FallbackSliceSvg index={0} golden />
              )}
            </div>
          </button>
        )}
      </div>

      {/* Editorial Copy & Badges + CTA */}
      <div
        style={{
          width: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          textAlign: 'center',
          gap: 10,
          opacity: claiming ? 0 : 1,
          transform: claiming ? 'translateY(12px)' : 'translateY(0)',
          transition: 'opacity 260ms ease, transform 280ms ease',
        }}
      >
        {/* Seeds pill */}
        <div
          className="tabular-nums"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '6px 14px',
            borderRadius: 999,
            backgroundColor: seedsZero
              ? 'rgba(255, 107, 0, 0.14)'
              : 'rgba(24, 24, 27, 0.06)',
            border: seedsZero
              ? '1px solid rgba(31, 110, 67, 0.22)'
              : '1px solid rgba(24, 24, 27, 0.08)',
            color: seedsZero ? 'var(--ink-primary)' : 'var(--ink-muted)',
            fontSize: 13,
            fontWeight: 800,
            letterSpacing: '0.03em',
          }}
        >
          {seedsZero && (
            <span
              aria-hidden="true"
              style={{
                width: 8,
                height: 8,
                borderRadius: '50%',
                backgroundColor: 'var(--leaf-green)',
              }}
            />
          )}
          <span>{seedBadgeText}</span>
        </div>

        {/* Main Headline */}
        <h2
          style={{
            margin: 0,
            fontSize: 28,
            fontWeight: 800,
            lineHeight: 1.08,
            letterSpacing: '-0.02em',
            color: 'var(--ink-primary)',
          }}
        >
          {result.hasGoldenSlice ? 'ЗОЛОТАЯ ДОЛЬКА!' : 'МАНДАРИН ОЧИЩЕН!'}
        </h2>

        {/* Ticket / Status Subhead */}
        <div
          style={{
            fontSize: 16,
            fontWeight: 600,
            color: result.hasGoldenSlice ? 'var(--citrus-signal)' : 'var(--ink-primary)',
          }}
        >
          {result.hasGoldenSlice
            ? '+1 билет в розыгрыш'
            : `Билетов в розыгрыше: ${result.ticketsTotal}`}
        </div>

        {/* 1-line witty 2027 forecast */}
        <p
          style={{
            margin: '2px 0 6px',
            maxWidth: 340,
            fontSize: 14,
            fontWeight: 500,
            lineHeight: 1.4,
            color: 'var(--ink-muted)',
          }}
        >
          «{result.predictionText}»
        </p>

        {/* Primary #FF6B00 pill CTA */}
        <button
          type="button"
          disabled={claiming}
          onClick={handleClaim}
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
            transition: 'transform 120ms ease, box-shadow 150ms ease',
            marginTop: 4,
          }}
        >
          ЗАБРАТЬ БИЛЕТ
        </button>
      </div>

      <style>{`
        @keyframes goldenFloat {
          0%, 100% {
            transform: translateY(0px) rotate(-4deg);
          }
          50% {
            transform: translateY(-7px) rotate(2deg);
          }
        }
      `}</style>
    </section>
  );
};

const FallbackSliceSvg: React.FC<{ index: number; golden?: boolean }> = ({
  index,
  golden = false,
}) => {
  const fillA = golden ? '#FFE57F' : index % 2 === 0 ? '#FFA336' : '#FF8C1A';
  const fillB = golden ? '#F59E0B' : '#FF6B00';
  const stroke = golden ? '#FFFBEB' : '#F5EFE4';
  return (
    <svg width="100%" height="100%" viewBox="0 0 100 100" aria-hidden="true">
      <path
        d="M16 58C18 30 42 14 78 24C86 26 90 36 86 48C78 72 52 86 26 76C18 73 15 66 16 58Z"
        fill={fillA}
        stroke={stroke}
        strokeWidth="3"
      />
      <path
        d="M24 56C26 36 45 24 72 31C68 54 48 68 28 64C24 63 23 60 24 56Z"
        fill={fillB}
        opacity="0.85"
      />
      <path
        d="M34 38C45 31 58 29 68 32"
        stroke="rgba(255,255,255,0.65)"
        strokeWidth="2.5"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
};

const FallbackStemSvg: React.FC = () => (
  <svg width="100%" height="100%" viewBox="0 0 100 100" aria-hidden="true">
    <path
      d="M52 24C46 42 48 62 56 76"
      stroke="#3F6E2A"
      strokeWidth="4.5"
      strokeLinecap="round"
      fill="none"
    />
    <path
      d="M49 36C34 22 14 26 12 42C24 48 40 46 49 36Z"
      fill="#1F6E43"
    />
    <path
      d="M50 52C64 38 86 40 88 56C74 64 58 62 50 52Z"
      fill="#1A5C38"
    />
  </svg>
);

const FallbackPeelCurlSvg: React.FC = () => (
  <svg width="100%" height="100%" viewBox="0 0 100 100" aria-hidden="true">
    <path
      d="M14 58C26 32 54 22 78 36C88 42 88 60 72 68C58 75 44 64 34 72C24 80 10 72 14 58Z"
      fill="#FF7B1A"
      stroke="#F5EFE4"
      strokeWidth="4"
    />
  </svg>
);

export default PhaseReveal;
