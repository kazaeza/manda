import React, { useEffect, useRef, useState } from 'react';
import { soundEngine } from '../audio/soundEngine';
import * as maxBridge from '../bridge/maxBridge';
import { ASSET_URLS } from '../engine/sceneLayout';
import type { PhaseRevealProps } from '../types/game';

const SLICE_SPRITES = [
  ASSET_URLS.sliceRegular1,
  ASSET_URLS.sliceRegular2,
  ASSET_URLS.sliceRegular3,
] as const;

/**
 * Brief celebratory split-bloom morph (< 0.85s) that splits the freshly polished
 * glossy mandarin directly into 10 wedges on the porcelain dish, then seamlessly
 * hands off to the 10-slice Seed-Gacha eating & sharing flow.
 */
export const PhaseReveal: React.FC<PhaseRevealProps> = ({
  result,
  onClaimTicket,
}) => {
  const [bloomed, setBloomed] = useState(false);
  const [brokenAssets, setBrokenAssets] = useState<Record<string, boolean>>({});
  const doneRef = useRef(false);

  useEffect(() => {
    soundEngine.playRevealBloom();
    maxBridge.hapticNotification('success');

    const splitTimer = window.setTimeout(() => {
      setBloomed(true);
    }, 40);

    const finishTimer = window.setTimeout(() => {
      if (!doneRef.current) {
        doneRef.current = true;
        onClaimTicket();
      }
    }, 820);

    return () => {
      window.clearTimeout(splitTimer);
      window.clearTimeout(finishTimer);
    };
  }, [onClaimTicket]);

  const markBroken = (key: string) => {
    setBrokenAssets((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };

  return (
    <section
      onClick={() => {
        if (!doneRef.current) {
          doneRef.current = true;
          onClaimTicket();
        }
      }}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px 20px 28px',
        position: 'relative',
        overflow: 'hidden',
        cursor: 'pointer',
      }}
    >
      {/* Top earned skill pills */}
      <div
        style={{
          minHeight: 28,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginBottom: 18,
          opacity: bloomed ? 1 : 0,
          transform: bloomed ? 'translateY(0)' : 'translateY(6px)',
          transition: 'opacity 280ms ease, transform 320ms var(--ease-spring)',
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
              backgroundColor: 'rgba(36, 99, 235, 0.12)',
              color: 'var(--max-cobalt)',
            }}
          >
            ИДЕАЛЬНАЯ СПИРАЛЬ · +1 БИЛЕТ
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
              backgroundColor: 'rgba(31, 110, 67, 0.12)',
              color: 'var(--leaf-green)',
            }}
          >
            100% ГЛЯНЕЦ · +1 БИЛЕТ
          </span>
        )}
      </div>

      {/* Porcelain dish + intact glossy mandarin splitting into 10-wedge rosette */}
      <div
        style={{
          position: 'relative',
          width: 280,
          height: 280,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {/* Subtle warm porcelain dish */}
        <div
          style={{
            position: 'absolute',
            width: 248,
            height: 248,
            borderRadius: '50%',
            background:
              'radial-gradient(circle at 38% 32%, rgba(255,255,255,0.92) 0%, rgba(248,242,231,0.86) 66%, rgba(232,223,207,0.82) 100%)',
            border: '1.5px solid rgba(255, 255, 255, 0.9)',
            boxShadow:
              '0 18px 36px rgba(24, 24, 27, 0.11), inset 0 2px 10px rgba(255, 255, 255, 0.9), inset 0 -6px 14px rgba(182, 166, 140, 0.2)',
            transform: bloomed ? 'scale(1)' : 'scale(0.86)',
            opacity: bloomed ? 1 : 0,
            transition: 'transform 420ms var(--ease-spring), opacity 300ms ease',
            pointerEvents: 'none',
          }}
        />

        {/* Intact glossy mandarin cross-fading out */}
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
              width: 204,
              height: 204,
              objectFit: 'contain',
              transform: bloomed
                ? 'translate(-50%, -50%) scale(1.12)'
                : 'translate(-50%, -50%) scale(1)',
              opacity: bloomed ? 0 : 1,
              transition: 'opacity 240ms ease-out, transform 260ms ease-out',
              pointerEvents: 'none',
              zIndex: 18,
            }}
          />
        )}

        {/* 10 slices blooming into rosette */}
        <div style={{ position: 'relative', width: 220, height: 220 }}>
          {Array.from({ length: 10 }, (_, index) => {
            const angleDeg = index * 36 - 90;
            const angleRad = (angleDeg * Math.PI) / 180;
            const radius = bloomed ? 76 : 0;
            const dx = Math.cos(angleRad) * radius;
            const dy = Math.sin(angleRad) * radius;
            const rot = angleDeg + 90;
            const spriteSrc = SLICE_SPRITES[index % SLICE_SPRITES.length];
            const isBroken = brokenAssets[spriteSrc];

            return (
              <div
                key={index}
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 78,
                  height: 78,
                  transform: `translate(-50%, -50%) translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${bloomed ? 1 : 0.6})`,
                  transition: `transform 460ms var(--ease-spring) ${index * 16}ms, opacity 240ms ease ${index * 14}ms`,
                  opacity: bloomed ? 1 : 0,
                  zIndex: 12,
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
                  <svg width="100%" height="100%" viewBox="0 0 100 100" aria-hidden="true">
                    <path
                      d="M16 58C18 30 42 14 78 24C86 26 90 36 86 48C78 72 52 86 26 76C18 73 15 66 16 58Z"
                      fill="#FF8C1A"
                      stroke="#F5EFE4"
                      strokeWidth="3"
                    />
                  </svg>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Brief festive subtitle */}
      <div
        style={{
          marginTop: 18,
          textAlign: 'center',
          opacity: bloomed ? 1 : 0,
          transform: bloomed ? 'translateY(0)' : 'translateY(8px)',
          transition: 'opacity 280ms ease 80ms, transform 320ms var(--ease-spring) 80ms',
        }}
      >
        <div
          style={{
            fontSize: 22,
            fontWeight: 800,
            letterSpacing: '-0.02em',
            color: 'var(--ink-primary)',
          }}
        >
          РАСКРЫВАЕМ ДОЛЬКИ!
        </div>
        <div
          style={{
            marginTop: 4,
            fontSize: 13.5,
            fontWeight: 600,
            color: 'var(--ink-muted)',
          }}
        >
          Внутри могут быть счастливые косточки ✨
        </div>
      </div>
    </section>
  );
};

export default PhaseReveal;
