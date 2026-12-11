export interface StageMetrics {
  width: number;
  height: number;
  dpr: number;
  fruitCenterX: number;
  fruitCenterY: number;
  fruitDiameter: number;
  assetScale: number;
}

export const SPRITE_CANVAS_SIZE = 1024;
export const SPRITE_FRUIT_DIAMETER = 680;

export const ASSET_URLS = {
  wholePeel: './assets/mandarin_whole_peel.webp',
  albedoBase: './assets/mandarin_albedo_base.webp',
  gloss100: './assets/mandarin_gloss_100.webp',
  albedoOverlay: './assets/albedo_overlay_texture.webp',
  stemWithLeaves: './assets/stem_with_leaves.webp',
  peelOuter: './assets/peel_texture_outer.webp',
  peelInner: './assets/peel_texture_inner.webp',
  sliceRegular1: './assets/slice_regular_1.webp',
  sliceRegular2: './assets/slice_regular_2.webp',
  sliceRegular3: './assets/slice_regular_3.webp',
  sliceGolden: './assets/slice_golden.webp',
  peelBentPrank: './assets/peel_bent_prank.webp',
  paperGrainTile: './assets/paper_grain_tile.webp',
  bgNewYearTable: './assets/bg_newyear_table.webp',
  seedCommon: './assets/seed_common.webp',
  seedSilver: './assets/seed_silver.webp',
  seedGold: './assets/seed_gold.webp',
  seedLegendary: './assets/seed_legendary.webp',
} as const;

export function getStageMetrics(
  cssWidth: number,
  cssHeight: number,
): StageMetrics {
  const width = Math.max(1, cssWidth);
  const height = Math.max(1, cssHeight);
  const dpr =
    typeof window !== 'undefined'
      ? Math.min(window.devicePixelRatio || 1, 2)
      : 1;

  const fruitDiameter = Math.round(
    Math.max(170, Math.min(width * 0.62, height * 0.48, 280)),
  );
  const fruitCenterX = width * 0.5;
  const fruitCenterY = height * 0.48;
  const assetScale = fruitDiameter / SPRITE_FRUIT_DIAMETER;

  return {
    width,
    height,
    dpr,
    fruitCenterX,
    fruitCenterY,
    fruitDiameter,
    assetScale,
  };
}

export function getSpriteDrawSize(fruitDiameter: number): number {
  return fruitDiameter * (SPRITE_CANVAS_SIZE / SPRITE_FRUIT_DIAMETER);
}

const imagePromiseCache = new Map<string, Promise<HTMLImageElement>>();
const loadedImageCache = new Map<string, HTMLImageElement>();

export function loadImage(url: string): Promise<HTMLImageElement> {
  const existing = imagePromiseCache.get(url);
  if (existing) {
    return existing;
  }

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';

    img.onload = () => {
      loadedImageCache.set(url, img);
      resolve(img);
    };
    img.onerror = () => {
      imagePromiseCache.delete(url);
      reject(new Error(`Failed to load image: ${url}`));
    };

    img.src = url;
    if (img.complete && img.naturalWidth > 0) {
      loadedImageCache.set(url, img);
      resolve(img);
    }
  });

  imagePromiseCache.set(url, promise);
  return promise;
}

export function preloadImages(urls: readonly string[]): Promise<HTMLImageElement[]> {
  return Promise.all(urls.map((url) => loadImage(url)));
}

export function getCachedImage(url: string): HTMLImageElement | undefined {
  return loadedImageCache.get(url);
}
