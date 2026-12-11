import {
  deviceStorageGet,
  deviceStorageSet,
  getInitData,
  getUnsafeUserId,
  isInsideMax,
} from '../bridge/maxBridge';
import type {
  GiftClaimResponse,
  GiftCreateResponse,
  SessionResult,
  UserStats,
} from '../types/game';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.trim() || '';
const BOT_USERNAME =
  (import.meta.env.VITE_BOT_USERNAME as string | undefined)?.trim() ||
  'mandarin_max_bot';

const DEMO_STORAGE_KEY = 'mandarin_max_demo_state_v1';
const BASE62_CHARS =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const CODE8_REGEX = /^[A-Za-z0-9]{8}$/;

const PREDICTIONS_2027: readonly string[] = [
  'В 2027 году твои сообщения будут открывать быстрее, чем шампанское.',
  'Год обещает ноль токсичных чатов и минимум три внезапных отпуска.',
  'Твоё главное суперумение в 2027-м — отвечать «давай» только на лучшее.',
  'Ближайший мандарин без косточек сулит премию раньше весны.',
  'В 2027 году все дедлайны будут сами сдвигаться в твою пользу.',
  'Ожидается резкий скачок удачи: особенно по пятницам после 18:00.',
  'В новом году даже утренний будильник зазвучит как комплимент.',
  'Звёзды намекают: пора забронировать место под ещё один счастливый повод.',
  'В 2027-м любая случайная переписка сможет обернуться отличной историей.',
  'Тебя ждёт год лёгких решений, тёплых встреч и идеальной кожуры.',
  'Ни одной потерянной посылки и ни одного скучного выходного в 2027 году.',
  'Твой следующий год пахнет хвоей, свежей цедрой и чистой победой.',
];

interface StoredDemoSession {
  sessionId: string;
  seedsCount: number;
  hasGoldenSlice: boolean;
  predictionText: string;
  slicesLeft: number;
  idealSpiral: boolean;
  perfection100: boolean;
  albedoDurationMs: number;
}

interface StoredDemoGift {
  code: string;
  type: 'slice' | 'prank';
  senderId: string;
  claimed: boolean;
  createdAt: number;
}

interface DemoState {
  actorId: string;
  lastResetDate: string;
  peeledToday: number;
  stats: UserStats;
  sessions: Record<string, StoredDemoSession>;
  gifts: Record<string, StoredDemoGift>;
  claimedExternalCodes: string[];
}

function getTodayKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function generateBase62(length: number): string {
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += BASE62_CHARS[bytes[i] % BASE62_CHARS.length];
  }
  return out;
}

export function buildGiftLinks(
  type: 'slice' | 'prank',
  code: string,
): { deepLink: string; webShareLink: string; shareLink: string } {
  const prefix = type === 'slice' ? 'd' : 'p';
  const startParam = `${prefix}${code}`;
  const deepLink = `https://max.ru/${BOT_USERNAME}?startapp=${startParam}`;
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://localhost';
  const pathname =
    typeof window !== 'undefined' ? window.location.pathname : '/';
  const webShareLink = `${origin}${pathname}?startapp=${startParam}`;
  const shareLink = isInsideMax() ? deepLink : webShareLink;
  return { deepLink, webShareLink, shareLink };
}

function createInitialDemoState(): DemoState {
  const unsafeId = getUnsafeUserId();
  return {
    actorId: unsafeId ? `max_${unsafeId}` : `demo_${generateBase62(10)}`,
    lastResetDate: getTodayKey(),
    peeledToday: 0,
    stats: {
      attemptsLeft: 3,
      ticketsTotal: 0,
      mandarinsPeeled: 0,
      slicesShared: 0,
      slicesEaten: 0,
      perfectSpirals: 0,
      surgeonsCount: 0,
    },
    sessions: {},
    gifts: {},
    claimedExternalCodes: [],
  };
}

async function loadDemoState(): Promise<DemoState> {
  const raw = await deviceStorageGet(DEMO_STORAGE_KEY);
  let state: DemoState;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as Partial<DemoState>;
      const fallback = createInitialDemoState();
      state = {
        ...fallback,
        ...parsed,
        stats: {
          ...fallback.stats,
          ...(parsed.stats ?? {}),
        },
        sessions: parsed.sessions ?? {},
        gifts: parsed.gifts ?? {},
        claimedExternalCodes: parsed.claimedExternalCodes ?? [],
      };
    } catch {
      state = createInitialDemoState();
    }
  } else {
    state = createInitialDemoState();
  }

  const today = getTodayKey();
  if (state.lastResetDate !== today) {
    state.lastResetDate = today;
    state.peeledToday = 0;
    state.stats.attemptsLeft = Math.max(state.stats.attemptsLeft, 3);
  }

  const unsafeId = getUnsafeUserId();
  if (unsafeId) {
    state.actorId = `max_${unsafeId}`;
  }

  return state;
}

async function saveDemoState(state: DemoState): Promise<void> {
  await deviceStorageSet(DEMO_STORAGE_KEY, JSON.stringify(state));
}

function pickPrediction(seedInput: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seedInput.length; i++) {
    hash ^= seedInput.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const index = Math.abs(hash) % PREDICTIONS_2027.length;
  return PREDICTIONS_2027[index];
}

const localDemoApi = {
  async getStats(): Promise<UserStats> {
    const state = await loadDemoState();
    await saveDemoState(state);
    return { ...state.stats };
  },

  async completeSession(payload: {
    durationMs: number;
    idealSpiral: boolean;
    perfection100: boolean;
    albedoDurationMs?: number;
  }): Promise<SessionResult> {
    const state = await loadDemoState();

    // Daily attempt deduction (never blocks demo completely if user exhausted? Wait: respect attemptsLeft when > 0, or grant refill if 0? No, keep honest decrement >= 0)
    if (state.stats.attemptsLeft > 0) {
      state.stats.attemptsLeft -= 1;
    }

    const isFirstOfDay = state.peeledToday === 0;
    state.peeledToday += 1;
    state.stats.mandarinsPeeled += 1;
    if (payload.idealSpiral) state.stats.perfectSpirals += 1;
    if (payload.perfection100) state.stats.surgeonsCount += 1;

    // 25% chance of 0 seeds, else 1..7
    const seedsCount =
      Math.random() < 0.25 ? 0 : 1 + Math.floor(Math.random() * 7);

    // First mandarin of day guarantees Golden Slice; afterwards weighted by skill
    const goldenChance =
      0.25 +
      (payload.idealSpiral ? 0.25 : 0) +
      (payload.perfection100 ? 0.25 : 0);
    const hasGoldenSlice = isFirstOfDay || Math.random() < goldenChance;

    let ticketsEarned = 0;
    if (payload.perfection100) ticketsEarned += 1;
    if (payload.idealSpiral) ticketsEarned += 1;
    state.stats.ticketsTotal += ticketsEarned;

    const sessionId = `loc_${generateBase62(10)}`;
    const albedoDurationMs = payload.albedoDurationMs ?? 0;
    const predictionText = pickPrediction(
      `${sessionId}:${state.stats.mandarinsPeeled}:${seedsCount}`,
    );

    const session: StoredDemoSession = {
      sessionId,
      seedsCount,
      hasGoldenSlice,
      predictionText,
      slicesLeft: 10,
      idealSpiral: payload.idealSpiral,
      perfection100: payload.perfection100,
      albedoDurationMs,
    };
    state.sessions[sessionId] = session;

    await saveDemoState(state);

    return {
      sessionId,
      seedsCount,
      hasGoldenSlice,
      ticketsTotal: state.stats.ticketsTotal,
      predictionText,
      slicesLeft: 10,
      idealSpiral: payload.idealSpiral,
      perfection100: payload.perfection100,
      albedoDurationMs,
      isFirstOfDay,
    };
  },

  async createGift(payload: {
    sessionId: string;
    type: 'slice' | 'prank';
  }): Promise<GiftCreateResponse> {
    const state = await loadDemoState();
    const session = state.sessions[payload.sessionId];

    if (payload.type === 'slice') {
      if (session && session.slicesLeft <= 0) {
        throw new Error('Все дольки этого мандарина уже розданы');
      }
      if (session) {
        session.slicesLeft -= 1;
        if (session.slicesLeft === 0) {
          state.stats.attemptsLeft += 1;
        }
      }
      state.stats.slicesShared += 1;
    }

    const code = generateBase62(8);
    state.gifts[code] = {
      code,
      type: payload.type,
      senderId: state.actorId,
      claimed: false,
      createdAt: Date.now(),
    };

    await saveDemoState(state);

    const { deepLink, webShareLink } = buildGiftLinks(payload.type, code);
    return { code, deepLink, webShareLink };
  },

  async claimGift(payload: {
    code: string;
    type: 'slice' | 'prank';
  }): Promise<GiftClaimResponse> {
    const state = await loadDemoState();

    if (!CODE8_REGEX.test(payload.code)) {
      return {
        ok: false,
        status: 'not_found',
        senderBonusGranted: false,
        reward: '',
        stats: { ...state.stats },
      };
    }

    const localGift = state.gifts[payload.code];
    if (localGift) {
      if (localGift.senderId === state.actorId) {
        return {
          ok: false,
          status: 'self_claim_blocked',
          senderBonusGranted: false,
          reward: '',
          stats: { ...state.stats },
        };
      }
      if (localGift.claimed) {
        return {
          ok: false,
          status: 'already_claimed',
          senderBonusGranted: false,
          reward: '',
          stats: { ...state.stats },
        };
      }
      localGift.claimed = true;
    } else if (state.claimedExternalCodes.includes(payload.code)) {
      return {
        ok: false,
        status: 'already_claimed',
        senderBonusGranted: false,
        reward: '',
        stats: { ...state.stats },
      };
    } else {
      state.claimedExternalCodes.push(payload.code);
    }

    state.stats.attemptsLeft += 1;
    state.stats.ticketsTotal += 1;
    if (payload.type === 'slice') {
      state.stats.slicesEaten += 1;
    }

    await saveDemoState(state);

    return {
      ok: true,
      status: 'claimed',
      senderBonusGranted: true,
      reward: '+1 попытка и +1 билет',
      stats: { ...state.stats },
    };
  },

  async recordEatSlice(
    sessionId: string,
    bonusTickets = 0,
  ): Promise<{ slicesLeft: number; stats: UserStats }> {
    const state = await loadDemoState();
    const session = state.sessions[sessionId];
    let slicesLeft = 0;

    if (session && session.slicesLeft > 0) {
      session.slicesLeft -= 1;
      slicesLeft = session.slicesLeft;
      if (slicesLeft === 0) {
        state.stats.attemptsLeft += 1;
      }
    }
    state.stats.slicesEaten += 1;
    if (bonusTickets > 0) {
      state.stats.ticketsTotal += bonusTickets;
    }

    await saveDemoState(state);
    return { slicesLeft, stats: { ...state.stats } };
  },

  async awardBonusTickets(delta: number): Promise<UserStats> {
    const state = await loadDemoState();
    if (delta > 0) {
      state.stats.ticketsTotal += delta;
      await saveDemoState(state);
    }
    return { ...state.stats };
  },
};

async function requestRemote<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const base = API_BASE.replace(/\/+$/, '');
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');
  const initData = getInitData();
  if (initData) {
    headers.set('X-Max-Init-Data', initData);
  }

  const response = await fetch(`${base}${path}`, {
    ...init,
    headers,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(
      `API ${response.status}: ${text || response.statusText}`,
    );
  }

  return (await response.json()) as T;
}

export const isDemoApiMode = API_BASE.length === 0;

export const apiClient = {
  async getStats(): Promise<UserStats> {
    if (isDemoApiMode) {
      return localDemoApi.getStats();
    }
    const remote = await requestRemote<Partial<UserStats>>('/api/stats', {
      method: 'GET',
    });
    return {
      attemptsLeft: remote.attemptsLeft ?? 3,
      ticketsTotal: remote.ticketsTotal ?? 0,
      mandarinsPeeled: remote.mandarinsPeeled ?? 0,
      slicesShared: remote.slicesShared ?? 0,
      slicesEaten: remote.slicesEaten ?? 0,
      perfectSpirals: remote.perfectSpirals ?? 0,
      surgeonsCount: remote.surgeonsCount ?? 0,
    };
  },

  async completeSession(payload: {
    durationMs: number;
    idealSpiral: boolean;
    perfection100: boolean;
    albedoDurationMs?: number;
  }): Promise<SessionResult> {
    if (isDemoApiMode) {
      return localDemoApi.completeSession(payload);
    }

    const remote = await requestRemote<Partial<SessionResult>>(
      '/api/session/complete',
      {
        method: 'POST',
        body: JSON.stringify({
          durationMs: payload.durationMs,
          idealSpiral: payload.idealSpiral,
          perfection100: payload.perfection100,
        }),
      },
    );

    return {
      sessionId: remote.sessionId ?? `rem_${generateBase62(8)}`,
      seedsCount: remote.seedsCount ?? 0,
      hasGoldenSlice: Boolean(remote.hasGoldenSlice),
      ticketsTotal: remote.ticketsTotal ?? 0,
      predictionText: remote.predictionText ?? PREDICTIONS_2027[0],
      slicesLeft: remote.slicesLeft ?? 10,
      idealSpiral: payload.idealSpiral,
      perfection100: payload.perfection100,
      albedoDurationMs: payload.albedoDurationMs ?? 0,
    };
  },

  async createGift(payload: {
    sessionId: string;
    type: 'slice' | 'prank';
  }): Promise<GiftCreateResponse> {
    if (isDemoApiMode) {
      return localDemoApi.createGift(payload);
    }

    const remote = await requestRemote<{ code: string; deepLink?: string }>(
      '/api/gift/create',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
    const links = buildGiftLinks(payload.type, remote.code);
    return {
      code: remote.code,
      deepLink: remote.deepLink || links.deepLink,
      webShareLink: links.webShareLink,
    };
  },

  async claimGift(payload: {
    code: string;
    type: 'slice' | 'prank';
  }): Promise<GiftClaimResponse> {
    if (isDemoApiMode) {
      return localDemoApi.claimGift(payload);
    }

    try {
      const remote = await requestRemote<Partial<GiftClaimResponse>>(
        '/api/gift/claim',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      const stats = remote.stats ?? (await this.getStats());
      return {
        ok: Boolean(remote.ok),
        status: remote.status ?? (remote.ok ? 'claimed' : 'not_found'),
        senderBonusGranted: Boolean(remote.senderBonusGranted),
        reward: remote.reward ?? '+1 попытка',
        stats,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      const stats = await this.getStats().catch(() =>
        createInitialDemoState().stats,
      );
      if (msg.includes('403')) {
        return {
          ok: false,
          status: 'self_claim_blocked',
          senderBonusGranted: false,
          reward: '',
          stats,
        };
      }
      if (msg.includes('409')) {
        return {
          ok: false,
          status: 'already_claimed',
          senderBonusGranted: false,
          reward: '',
          stats,
        };
      }
      return {
        ok: false,
        status: 'not_found',
        senderBonusGranted: false,
        reward: '',
        stats,
      };
    }
  },

  async recordEatSlice(
    sessionId: string,
    bonusTickets = 0,
  ): Promise<{ slicesLeft: number; stats: UserStats }> {
    if (isDemoApiMode) {
      return localDemoApi.recordEatSlice(sessionId, bonusTickets);
    }
    return localDemoApi.recordEatSlice(sessionId, bonusTickets);
  },

  async awardBonusTickets(delta: number): Promise<UserStats> {
    return localDemoApi.awardBonusTickets(delta);
  },
};
