export type HapticImpactStyle = 'light' | 'medium' | 'heavy' | 'rigid' | 'soft';
export type HapticNotificationType = 'error' | 'success' | 'warning';
export type ShareResultStatus = 'shared' | 'cancelled';

export interface MaxUserUnsafe {
  id?: number;
  first_name?: string;
  username?: string;
}

export interface MaxDeviceStorage {
  getItem?: (
    key: string,
    callback?: (error: unknown, value?: string | null) => void,
  ) => Promise<string | null> | void;
  setItem?: (
    key: string,
    value: string,
    callback?: (error: unknown, success?: boolean) => void,
  ) => Promise<void> | void;
}

export interface MaxWebApp {
  initData?: string;
  initDataUnsafe?: {
    start_param?: string;
    user?: MaxUserUnsafe;
  };
  platform?: string;
  ready?: () => void;
  expand?: () => void;
  HapticFeedback?: {
    impactOccurred?: (style: HapticImpactStyle) => void;
    notificationOccurred?: (type: HapticNotificationType) => void;
    selectionChanged?: () => void;
  };
  BackButton?: {
    isVisible?: boolean;
    show?: () => void;
    hide?: () => void;
    onClick?: (cb: () => void) => void;
    offClick?: (cb: () => void) => void;
  };
  DeviceStorage?: MaxDeviceStorage;
  shareMaxContent?: (payload: {
    text: string;
    link: string;
  }) => Promise<{ status?: string } | boolean | void> | void;
  downloadFile?: (url: string, fileName: string) => Promise<void> | void;
}

declare global {
  interface Window {
    WebApp?: MaxWebApp;
  }
}

type ToastHandler = (message: string) => void;

let toastHandler: ToastHandler | null = null;
const backButtonListeners = new Set<() => void>();

export function registerToastHandler(handler: ToastHandler | null): void {
  toastHandler = handler;
}

function emitToast(message: string): void {
  if (toastHandler) {
    toastHandler(message);
  }
}

function getWebApp(): MaxWebApp | undefined {
  return typeof window !== 'undefined' ? window.WebApp : undefined;
}

export function ready(): void {
  if (!isInsideMax()) return;
  try {
    const ret = getWebApp()?.ready?.() as unknown;
    Promise.resolve(ret).catch(() => {});
  } catch {
    // Ignore outside MAX WebView
  }
}

export function getInitData(): string {
  try {
    return getWebApp()?.initData ?? '';
  } catch {
    return '';
  }
}

export function getUserName(): string {
  try {
    const firstName = getWebApp()?.initDataUnsafe?.user?.first_name;
    if (typeof firstName === 'string' && firstName.trim().length > 0) {
      return firstName.trim();
    }
  } catch {
    // Fallback below
  }
  return 'Друг';
}

export function getUnsafeUserId(): number | null {
  try {
    const id = getWebApp()?.initDataUnsafe?.user?.id;
    return typeof id === 'number' && Number.isFinite(id) ? id : null;
  } catch {
    return null;
  }
}

export function getStartParam(): string | null {
  try {
    const bridgeParam = getWebApp()?.initDataUnsafe?.start_param;
    if (typeof bridgeParam === 'string' && bridgeParam.trim().length > 0) {
      return bridgeParam.trim();
    }
  } catch {
    // Fallback to URL query
  }

  if (typeof window !== 'undefined') {
    try {
      const urlParam = new URLSearchParams(window.location.search).get(
        'startapp',
      );
      if (urlParam && urlParam.trim().length > 0) {
        return urlParam.trim();
      }
    } catch {
      // Ignore malformed URL
    }
  }

  return null;
}

export function getPlatform(): string {
  try {
    const platform = getWebApp()?.platform;
    if (typeof platform === 'string' && platform.trim().length > 0) {
      return platform.trim();
    }
  } catch {
    // Fallback
  }
  return 'web';
}

export function isInsideMax(): boolean {
  const webApp = getWebApp();
  if (!webApp) return false;

  return (
    (typeof webApp.initData === 'string' && webApp.initData.length > 0) ||
    typeof webApp.initDataUnsafe?.user?.id === 'number'
  );
}

export function hapticImpact(style: HapticImpactStyle = 'light'): void {
  if (!isInsideMax()) return;
  try {
    getWebApp()?.HapticFeedback?.impactOccurred?.(style);
  } catch {
    // No-op on web/desktop
  }
}

export function hapticNotification(type: HapticNotificationType): void {
  if (!isInsideMax()) return;
  try {
    getWebApp()?.HapticFeedback?.notificationOccurred?.(type);
  } catch {
    // No-op on web/desktop
  }
}

export function hapticSelection(): void {
  if (!isInsideMax()) return;
  try {
    getWebApp()?.HapticFeedback?.selectionChanged?.();
  } catch {
    // No-op on web/desktop
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      document.body.appendChild(textarea);
      textarea.select();
      const copied = document.execCommand('copy');
      document.body.removeChild(textarea);
      return copied;
    } catch {
      return false;
    }
  }

  return false;
}

export async function shareMaxContent(payload: {
  text: string;
  link: string;
}): Promise<ShareResultStatus> {
  const webApp = getWebApp();
  if (isInsideMax() && typeof webApp?.shareMaxContent === 'function') {
    try {
      const result = await webApp.shareMaxContent(payload);
      if (
        result &&
        typeof result === 'object' &&
        'status' in result &&
        result.status === 'cancelled'
      ) {
        return 'cancelled';
      }
      if (result === false) {
        return 'cancelled';
      }
      return 'shared';
    } catch {
      // Fallback below if bridge call rejects
    }
  }

  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      await navigator.share({
        text: payload.text,
        url: payload.link,
      });
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return 'cancelled';
      }
      // Otherwise fall back to clipboard copy
    }
  }

  const shareMessage = payload.text
    ? `${payload.text}\n${payload.link}`
    : payload.link;
  const copied = await copyToClipboard(shareMessage);
  emitToast(
    copied
      ? 'Ссылка скопирована'
      : 'Скопируйте ссылку из адресной строки',
  );
  return copied ? 'shared' : 'cancelled';
}

export async function downloadFile(
  dataUrlOrBlobUrl: string,
  fileName: string,
): Promise<void> {
  const webApp = getWebApp();
  if (isInsideMax() && typeof webApp?.downloadFile === 'function') {
    try {
      await webApp.downloadFile(dataUrlOrBlobUrl, fileName);
      return;
    } catch {
      // Fallback to browser download
    }
  }

  if (typeof document === 'undefined') return;

  let href = dataUrlOrBlobUrl;
  let objectUrlToRevoke: string | null = null;

  if (dataUrlOrBlobUrl.startsWith('data:')) {
    try {
      const response = await fetch(dataUrlOrBlobUrl);
      const blob = await response.blob();
      objectUrlToRevoke = URL.createObjectURL(blob);
      href = objectUrlToRevoke;
    } catch {
      href = dataUrlOrBlobUrl;
    }
  }

  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);

  if (objectUrlToRevoke) {
    window.setTimeout(() => URL.revokeObjectURL(objectUrlToRevoke!), 1500);
  }
}

const DEVICE_STORAGE_TIMEOUT_MS = 350;

export async function deviceStorageGet(key: string): Promise<string | null> {
  const storage = isInsideMax() ? getWebApp()?.DeviceStorage : undefined;
  if (storage?.getItem) {
    try {
      const value = await new Promise<string | null>((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('DeviceStorage.getItem timeout'));
          }
        }, DEVICE_STORAGE_TIMEOUT_MS);

        const finish = (err: unknown, val?: string | null) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (err) reject(err);
          else resolve(val ?? null);
        };

        const maybePromise = storage.getItem!(key, (err, val) => {
          finish(err, val);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (val) => finish(null, val),
            (err) => finish(err),
          );
        }
      });
      if (value !== null) {
        return value;
      }
    } catch {
      // Fallback to localStorage
    }
  }

  try {
    return typeof window !== 'undefined'
      ? window.localStorage.getItem(key)
      : null;
  } catch {
    return null;
  }
}

export async function deviceStorageSet(
  key: string,
  value: string,
): Promise<void> {
  const storage = isInsideMax() ? getWebApp()?.DeviceStorage : undefined;
  if (storage?.setItem) {
    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('DeviceStorage.setItem timeout'));
          }
        }, DEVICE_STORAGE_TIMEOUT_MS);

        const finish = (err?: unknown) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };

        const maybePromise = storage.setItem!(key, value, (err) => {
          finish(err);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            () => finish(),
            (err) => finish(err),
          );
        }
      });
    } catch {
      // Fallback to localStorage
    }
  }

  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Storage quota or private mode
  }
}

export function showBackButton(): void {
  if (!isInsideMax()) return;
  try {
    getWebApp()?.BackButton?.show?.();
  } catch {
    // No-op
  }
}

export function hideBackButton(): void {
  if (!isInsideMax()) return;
  try {
    getWebApp()?.BackButton?.hide?.();
  } catch {
    // No-op
  }
}

export function onBackButtonClick(cb: () => void): () => void {
  if (!isInsideMax()) {
    return () => {};
  }
  backButtonListeners.add(cb);
  const backButton = getWebApp()?.BackButton;
  try {
    backButton?.onClick?.(cb);
  } catch {
    // No-op
  }

  return () => {
    backButtonListeners.delete(cb);
    try {
      backButton?.offClick?.(cb);
    } catch {
      // No-op
    }
  };
}
