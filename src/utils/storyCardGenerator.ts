import * as maxBridge from '../bridge/maxBridge';
import {
  ASSET_URLS,
  getCachedImage,
  loadImage,
} from '../engine/sceneLayout';
import type { SessionResult, UserStats } from '../types/game';

export interface StoryCardPayload {
  result: SessionResult;
  stats: UserStats;
  userName: string;
}

const CARD_W = 1080;
const CARD_H = 1920;

function tryGetImageFast(url: string, timeoutMs = 80): Promise<HTMLImageElement | null> {
  const cached = getCachedImage(url);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    return Promise.resolve(cached);
  }
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => resolve(null), timeoutMs);
    loadImage(url)
      .then((img) => {
        window.clearTimeout(timer);
        resolve(img);
      })
      .catch(() => {
        window.clearTimeout(timer);
        resolve(null);
      });
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapLines(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth) {
      current = next;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function drawFallbackMandarinArtwork(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  hasGolden: boolean,
): void {
  // Warm ambient shadow
  const shadow = ctx.createRadialGradient(cx, cy + radius * 0.72, 10, cx, cy + radius * 0.72, radius * 1.05);
  shadow.addColorStop(0, 'rgba(24, 24, 27, 0.16)');
  shadow.addColorStop(1, 'rgba(24, 24, 27, 0)');
  ctx.fillStyle = shadow;
  ctx.beginPath();
  ctx.ellipse(cx, cy + radius * 0.72, radius * 0.92, radius * 0.25, 0, 0, Math.PI * 2);
  ctx.fill();

  // 10 glossy citrus segments arranged radially
  for (let i = 0; i < 10; i++) {
    const angle = (i * Math.PI * 2) / 10 - Math.PI / 2;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);
    const grad = ctx.createLinearGradient(0, -radius * 0.9, 0, 0);
    grad.addColorStop(0, '#FFAE42');
    grad.addColorStop(0.55, '#FF6B00');
    grad.addColorStop(1, '#E04D00');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -14);
    ctx.quadraticCurveTo(radius * 0.34, -radius * 0.78, 0, -radius * 0.92);
    ctx.quadraticCurveTo(-radius * 0.34, -radius * 0.78, 0, -14);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 247, 234, 0.7)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }

  // Gloss specular crescent
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(cx - radius * 0.12, cy - radius * 0.12, radius * 0.56, Math.PI * 1.1, Math.PI * 1.48);
  ctx.stroke();
  ctx.restore();

  if (hasGolden) {
    ctx.save();
    ctx.translate(cx + radius * 0.56, cy - radius * 0.54);
    ctx.rotate(-0.35);
    const goldGrad = ctx.createLinearGradient(-70, -40, 70, 40);
    goldGrad.addColorStop(0, '#FFF3B0');
    goldGrad.addColorStop(0.5, '#FFC107');
    goldGrad.addColorStop(1, '#FF8F00');
    ctx.fillStyle = goldGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, 82, 42, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#FFFDF5';
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode story card PNG'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

export async function generateStoryCardDataUrl({
  result,
  stats,
  userName,
}: StoryCardPayload): Promise<string> {
  const [glossImg, goldenImg, paperImg] = await Promise.all([
    tryGetImageFast(ASSET_URLS.gloss100),
    result.hasGoldenSlice ? tryGetImageFast(ASSET_URLS.sliceGolden) : Promise.resolve(null),
    tryGetImageFast(ASSET_URLS.paperGrainTile),
  ]);

  let offscreen: OffscreenCanvas | null = null;
  let htmlCanvas: HTMLCanvasElement | null = null;
  let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;

  if (typeof OffscreenCanvas !== 'undefined') {
    offscreen = new OffscreenCanvas(CARD_W, CARD_H);
    ctx = offscreen.getContext('2d');
  }
  if (!ctx && typeof document !== 'undefined') {
    htmlCanvas = document.createElement('canvas');
    htmlCanvas.width = CARD_W;
    htmlCanvas.height = CARD_H;
    ctx = htmlCanvas.getContext('2d');
  }

  if (!ctx) {
    throw new Error('2D Canvas context is unavailable');
  }

  // 1. Warm #FAF6EE paper background
  ctx.fillStyle = '#FAF6EE';
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // Subtle paper texture tile if loaded
  if (paperImg) {
    ctx.save();
    ctx.globalAlpha = 0.28;
    const pattern = ctx.createPattern(paperImg, 'repeat');
    if (pattern) {
      ctx.fillStyle = pattern;
      ctx.fillRect(0, 0, CARD_W, CARD_H);
    }
    ctx.restore();
  }

  // Soft warm ambient glow behind artwork
  const centerGlow = ctx.createRadialGradient(
    CARD_W / 2,
    780,
    40,
    CARD_W / 2,
    780,
    460,
  );
  centerGlow.addColorStop(
    0,
    result.hasGoldenSlice ? 'rgba(255, 196, 61, 0.24)' : 'rgba(255, 107, 0, 0.14)',
  );
  centerGlow.addColorStop(1, 'rgba(250, 246, 238, 0)');
  ctx.fillStyle = centerGlow;
  ctx.fillRect(0, 280, CARD_W, 960);

  // 2. Decorative editorial hairline rules + millimeter ticks
  const marginX = 68;
  ctx.strokeStyle = '#D8D3C8';
  ctx.lineWidth = 2;
  ctx.strokeRect(marginX, 72, CARD_W - marginX * 2, CARD_H - 144);

  // Top & bottom hairline horizontal dividers
  ctx.beginPath();
  ctx.moveTo(marginX, 178);
  ctx.lineTo(CARD_W - marginX, 178);
  ctx.moveTo(marginX, CARD_H - 220);
  ctx.lineTo(CARD_W - marginX, CARD_H - 220);
  ctx.stroke();

  // Millimeter ruler notches along top divider
  ctx.beginPath();
  for (let x = marginX + 24; x < CARD_W - marginX - 16; x += 24) {
    const tall = (x - marginX) % 96 === 0;
    ctx.moveTo(x, 178);
    ctx.lineTo(x, 178 + (tall ? 14 : 7));
  }
  ctx.stroke();

  // 3. Top Header
  ctx.fillStyle = '#63605A';
  ctx.font = '700 26px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('МАНДАРИН MAX · 2027', marginX + 36, 138);

  ctx.textAlign = 'right';
  ctx.fillStyle = '#FF6B00';
  ctx.fillText(`БИЛЕТОВ: ${stats.ticketsTotal}`, CARD_W - marginX - 36, 138);

  // 4. Personalized first_name Greeting
  const safeName = (userName || 'Друг').trim().slice(0, 24);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#18181B';
  ctx.font = '800 58px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(`${safeName},`, CARD_W / 2, 295);

  ctx.fillStyle = '#63605A';
  ctx.font = '600 34px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('твой идеальный новогодний плод готов', CARD_W / 2, 355);

  // 5. Fruit Artwork
  const fruitCx = CARD_W / 2;
  const fruitCy = 720;
  if (glossImg) {
    const drawSize = 620;
    ctx.save();
    ctx.shadowColor = 'rgba(24, 24, 27, 0.16)';
    ctx.shadowBlur = 34;
    ctx.shadowOffsetY = 18;
    ctx.drawImage(
      glossImg,
      fruitCx - drawSize / 2,
      fruitCy - drawSize / 2,
      drawSize,
      drawSize,
    );
    ctx.restore();

    if (goldenImg) {
      ctx.save();
      ctx.shadowColor = 'rgba(255, 180, 0, 0.55)';
      ctx.shadowBlur = 28;
      ctx.drawImage(goldenImg, fruitCx + 50, fruitCy - 270, 230, 230);
      ctx.restore();
    }
  } else {
    drawFallbackMandarinArtwork(ctx, fruitCx, fruitCy, 235, result.hasGoldenSlice);
  }

  // 6. Earned Badges
  const badges: Array<{ label: string; bg: string; fg: string; border: string }> = [];
  if (result.idealSpiral) {
    badges.push({
      label: 'ИДЕАЛЬНАЯ СПИРАЛЬ',
      bg: 'rgba(36, 99, 235, 0.12)',
      fg: '#2463EB',
      border: 'rgba(36, 99, 235, 0.28)',
    });
  }
  if (result.perfection100) {
    badges.push({
      label: 'ХИРУРГ ПО МАНДАРИНАМ',
      bg: 'rgba(31, 110, 67, 0.12)',
      fg: '#1F6E43',
      border: 'rgba(31, 110, 67, 0.28)',
    });
  }
  if (result.seedsCount === 0) {
    badges.push({
      label: '0 КОСТОЧЕК!',
      bg: 'rgba(255, 107, 0, 0.14)',
      fg: '#1F6E43',
      border: 'rgba(255, 107, 0, 0.35)',
    });
  }
  if (result.hasGoldenSlice) {
    badges.push({
      label: 'ЗОЛОТАЯ ДОЛЬКА',
      bg: '#FFF1CC',
      fg: '#B45309',
      border: 'rgba(245, 158, 11, 0.45)',
    });
  }
  if (badges.length === 0) {
    badges.push({
      label: '10 СОЧНЫХ ДОЛЕК',
      bg: 'rgba(255, 107, 0, 0.12)',
      fg: '#F25C05',
      border: 'rgba(255, 107, 0, 0.3)',
    });
  }

  ctx.font = '800 26px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  let cursorY = 1090;
  let row: typeof badges = [];
  let rowWidth = 0;
  const maxRowW = CARD_W - marginX * 2 - 40;
  const gap = 16;

  const flushRow = (items: typeof badges, totalW: number, y: number) => {
    let startX = (CARD_W - totalW) / 2;
    for (const item of items) {
      const textW = ctx!.measureText(item.label).width;
      const pillW = textW + 48;
      const pillH = 60;
      drawRoundedRect(ctx!, startX, y, pillW, pillH, 30);
      ctx!.fillStyle = item.bg;
      ctx!.fill();
      ctx!.strokeStyle = item.border;
      ctx!.lineWidth = 2;
      ctx!.stroke();

      ctx!.fillStyle = item.fg;
      ctx!.textAlign = 'center';
      ctx!.fillText(item.label, startX + pillW / 2, y + 39);
      startX += pillW + gap;
    }
  };

  for (const badge of badges) {
    const pillW = ctx.measureText(badge.label).width + 48;
    const added = row.length === 0 ? pillW : rowWidth + gap + pillW;
    if (added > maxRowW && row.length > 0) {
      flushRow(row, rowWidth, cursorY);
      cursorY += 78;
      row = [badge];
      rowWidth = pillW;
    } else {
      row.push(badge);
      rowWidth = added;
    }
  }
  if (row.length > 0) {
    flushRow(row, rowWidth, cursorY);
    cursorY += 78;
  }

  // 7. 2027 Prediction Box
  const boxY = Math.max(cursorY + 34, 1285);
  const boxW = CARD_W - marginX * 2 - 72;
  const boxX = (CARD_W - boxW) / 2;
  drawRoundedRect(ctx, boxX, boxY, boxW, 290, 34);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#D8D3C8';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = '#F25C05';
  ctx.font = '800 24px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('ПРОГНОЗ НА 2027 ГОД', CARD_W / 2, boxY + 62);

  ctx.fillStyle = '#18181B';
  ctx.font = '700 36px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  const forecastLines = wrapLines(ctx, `«${result.predictionText}»`, boxW - 84);
  const lineHeight = 48;
  const startTextY = boxY + 132 + Math.max(0, (3 - forecastLines.length) * 16);
  forecastLines.slice(0, 3).forEach((line, idx) => {
    ctx!.fillText(line, CARD_W / 2, startTextY + idx * lineHeight);
  });

  // 8. Footer
  ctx.fillStyle = '#63605A';
  ctx.font = '600 26px "Onest", -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('Почисть свой мандарин и угости друзей в MAX', CARD_W / 2, CARD_H - 135);

  if (offscreen) {
    const blob = await offscreen.convertToBlob({ type: 'image/png' });
    return blobToDataUrl(blob);
  }
  return htmlCanvas!.toDataURL('image/png');
}

export async function generateAndDownloadStoryCard(
  payload: StoryCardPayload,
): Promise<void> {
  const dataUrl = await generateStoryCardDataUrl(payload);
  await maxBridge.downloadFile(dataUrl, 'mandarin-max-2027.png');
}
