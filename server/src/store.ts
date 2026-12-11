import { randomBytes, randomUUID } from 'node:crypto';

export type GiftType = 'slice' | 'prank';

export interface CompleteSessionInput {
  userId: number;
  durationMs: number;
  idealSpiral: boolean;
  perfection100: boolean;
}

export interface CompleteSessionResult {
  sessionId: string;
  seedsCount: number;
  hasGoldenSlice: boolean;
  ticketsTotal: number;
  predictionText: string;
  slicesLeft: number;
}

export interface CreateGiftInput {
  userId: number;
  sessionId: string;
  type: GiftType;
}

export interface CreateGiftResult {
  code: string;
  deepLink: string;
}

export interface ClaimGiftInput {
  claimerId: number;
  code: string;
  type: GiftType;
}

export interface ClaimGiftResult {
  ok: true;
  senderBonusGranted: boolean;
  reward: string;
}

export interface UserStats {
  attemptsLeft: number;
  ticketsTotal: number;
  mandarinsPeeled: number;
  slicesShared: number;
  perfectSpirals: number;
  surgeonsCount: number;
}

export interface MandarinStore {
  completeSession(input: CompleteSessionInput): Promise<CompleteSessionResult>;
  createGift(input: CreateGiftInput): Promise<CreateGiftResult>;
  claimGift(input: ClaimGiftInput): Promise<ClaimGiftResult>;
  getStats(userId: number): Promise<UserStats>;
}

export class StoreError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'StoreError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const MIN_PEEL_DURATION_MS = 8_000;
export const DAILY_BASE_ATTEMPTS = 3;
export const INITIAL_SLICES_PER_SESSION = 10;
export const GIFT_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const BASE62_CODE_RE = /^[A-Za-z0-9]{8}$/;

const BASE62_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

const PREDICTIONS_2027: readonly string[] = [
  'В 2027-м твоя кожура будет сниматься одной лентой с первой попытки.',
  'Год обещает сочные проекты и ноль белых ниточек альбедо на пути.',
  'Золотая долька намекает: удача уже выехала в твою сторону.',
  'В 2027 году тебе будут писать только хорошие новости (и друзья с дольками).',
  'Твоё терпение достойно звания хирурга по мандаринам.',
  'Запах свежего цитруса притянет неожиданный приятный бонус на неделе.',
  'Все сложные задачи 2027-го развалятся на ровные дольки без единой косточки.',
  'Звёзды советуют: меньше спешки, больше тактильного дзена.',
  'В этом году тебе точно не придётся искать конец скотча и край кожуры.',
  'Кто-то из друзей вот-вот пшикнет тебе корочкой — будь начеку.',
];

interface UserRecord {
  maxUserId: number;
  dailyDate: string;
  dailyUsed: number;
  dailyPeels: number;
  bonusAttempts: number;
  ticketsTotal: number;
  mandarinsPeeled: number;
  slicesShared: number;
  perfectSpirals: number;
  surgeonsCount: number;
}

interface SessionRecord {
  sessionId: string;
  userId: number;
  slicesLeft: number;
  createdAt: number;
}

interface GiftRecord {
  code: string;
  senderId: number;
  sessionId: string;
  type: GiftType;
  createdAt: number;
  expiresAt: number;
  claimedAt: number | null;
  claimerId: number | null;
}

export interface InMemoryStoreOptions {
  botUsername?: string;
  now?: () => number;
  random?: () => number;
}

function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Generates an unbiased 8-character `[A-Za-z0-9]` base62 token using `crypto.randomBytes`.
 */
export function generateBase62Code(length = 8): string {
  const maxUnbiased = 256 - (256 % BASE62_ALPHABET.length); // 248
  let result = '';
  while (result.length < length) {
    const buf = randomBytes(length * 2);
    for (let i = 0; i < buf.length && result.length < length; i++) {
      const byte = buf[i];
      if (byte < maxUnbiased) {
        result += BASE62_ALPHABET[byte % BASE62_ALPHABET.length];
      }
    }
  }
  return result;
}

/**
 * Clean standalone in-memory implementation of `MandarinStore`.
 *
 * Designed for zero-dependency execution, local development, and `node --test`.
 * Production deployments can swap in a Postgres + Redis adapter implementing `MandarinStore`
 * against the schema in `server/sql/schema.sql`.
 */
export class InMemoryMandarinStore implements MandarinStore {
  private readonly users = new Map<number, UserRecord>();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly gifts = new Map<string, GiftRecord>();
  private readonly botUsername: string;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(options: InMemoryStoreOptions = {}) {
    this.botUsername = options.botUsername ?? 'mandarin_max_bot';
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? (() => Math.random());
  }

  private getOrCreateUser(userId: number, nowMs: number): UserRecord {
    const today = utcDayKey(nowMs);
    let user = this.users.get(userId);
    if (!user) {
      user = {
        maxUserId: userId,
        dailyDate: today,
        dailyUsed: 0,
        dailyPeels: 0,
        bonusAttempts: 0,
        ticketsTotal: 0,
        mandarinsPeeled: 0,
        slicesShared: 0,
        perfectSpirals: 0,
        surgeonsCount: 0,
      };
      this.users.set(userId, user);
      return user;
    }

    if (user.dailyDate !== today) {
      user.dailyDate = today;
      user.dailyUsed = 0;
      user.dailyPeels = 0;
    }
    return user;
  }

  private computeAttemptsLeft(user: UserRecord): number {
    const dailyRemaining = Math.max(0, DAILY_BASE_ATTEMPTS - user.dailyUsed);
    return dailyRemaining + user.bonusAttempts;
  }

  async completeSession(input: CompleteSessionInput): Promise<CompleteSessionResult> {
    if (!Number.isFinite(input.durationMs) || input.durationMs < MIN_PEEL_DURATION_MS) {
      throw new StoreError(
        400,
        'ANTI_FRAUD_TOO_FAST',
        `Peeling duration must be at least ${MIN_PEEL_DURATION_MS}ms`,
      );
    }

    const nowMs = this.now();
    const user = this.getOrCreateUser(input.userId, nowMs);

    if (this.computeAttemptsLeft(user) <= 0) {
      throw new StoreError(429, 'NO_ATTEMPTS_LEFT', 'No peeling attempts remaining today');
    }

    // Deduct 1 attempt from daily allowance first, then bonus attempts.
    if (user.dailyUsed < DAILY_BASE_ATTEMPTS) {
      user.dailyUsed += 1;
    } else {
      user.bonusAttempts = Math.max(0, user.bonusAttempts - 1);
    }

    // 1st mandarin of the day guarantees a Golden Slice; subsequent peels use bonus-weighted odds.
    const isFirstMandarinOfDay = user.dailyPeels === 0;
    const goldenProbability =
      0.2 + (input.idealSpiral ? 0.15 : 0) + (input.perfection100 ? 0.15 : 0);
    const hasGoldenSlice = isFirstMandarinOfDay || this.random() < goldenProbability;

    // 25% chance of 0 seeds, otherwise uniform 1..7.
    const seedsCount =
      this.random() < 0.25 ? 0 : Math.floor(this.random() * 7) + 1;

    if (hasGoldenSlice) {
      user.ticketsTotal += 1;
    }
    if (input.perfection100) {
      user.ticketsTotal += 1;
      user.surgeonsCount += 1;
    }
    if (input.idealSpiral) {
      user.perfectSpirals += 1;
    }

    user.dailyPeels += 1;
    user.mandarinsPeeled += 1;

    const sessionId = randomUUID();
    this.sessions.set(sessionId, {
      sessionId,
      userId: input.userId,
      slicesLeft: INITIAL_SLICES_PER_SESSION,
      createdAt: nowMs,
    });

    const predictionIdx = Math.floor(this.random() * PREDICTIONS_2027.length) % PREDICTIONS_2027.length;

    return {
      sessionId,
      seedsCount,
      hasGoldenSlice,
      ticketsTotal: user.ticketsTotal,
      predictionText: PREDICTIONS_2027[predictionIdx],
      slicesLeft: INITIAL_SLICES_PER_SESSION,
    };
  }

  async createGift(input: CreateGiftInput): Promise<CreateGiftResult> {
    if (input.type !== 'slice' && input.type !== 'prank') {
      throw new StoreError(400, 'INVALID_GIFT_TYPE', 'Gift type must be "slice" or "prank"');
    }

    const session = this.sessions.get(input.sessionId);
    if (!session) {
      throw new StoreError(404, 'SESSION_NOT_FOUND', 'Session not found');
    }
    if (session.userId !== input.userId) {
      throw new StoreError(403, 'SESSION_FORBIDDEN', 'Session belongs to another user');
    }

    const nowMs = this.now();
    const user = this.getOrCreateUser(input.userId, nowMs);

    if (input.type === 'slice') {
      if (session.slicesLeft <= 0) {
        throw new StoreError(409, 'NO_SLICES_LEFT', 'No slices left in this session');
      }
      session.slicesLeft -= 1;
      user.slicesShared += 1;
    }

    let code = generateBase62Code(8);
    while (this.gifts.has(code)) {
      code = generateBase62Code(8);
    }

    this.gifts.set(code, {
      code,
      senderId: input.userId,
      sessionId: input.sessionId,
      type: input.type,
      createdAt: nowMs,
      expiresAt: nowMs + GIFT_TTL_MS,
      claimedAt: null,
      claimerId: null,
    });

    const prefix = input.type === 'slice' ? 'd' : 'p';
    const deepLink = `https://max.ru/${this.botUsername}?startapp=${prefix}${code}`;

    return { code, deepLink };
  }

  async claimGift(input: ClaimGiftInput): Promise<ClaimGiftResult> {
    if (!BASE62_CODE_RE.test(input.code)) {
      throw new StoreError(400, 'INVALID_GIFT_CODE', 'Gift code must be 8 base62 characters');
    }
    if (input.type !== 'slice' && input.type !== 'prank') {
      throw new StoreError(400, 'INVALID_GIFT_TYPE', 'Gift type must be "slice" or "prank"');
    }

    const nowMs = this.now();
    const gift = this.gifts.get(input.code);
    if (!gift || gift.expiresAt <= nowMs) {
      throw new StoreError(404, 'GIFT_NOT_FOUND', 'Gift not found or expired');
    }
    if (gift.type !== input.type) {
      throw new StoreError(400, 'GIFT_TYPE_MISMATCH', 'Gift type does not match');
    }

    // Strict self-claim protection: sender cannot claim their own gift.
    if (gift.senderId === input.claimerId) {
      throw new StoreError(403, 'SELF_CLAIM_FORBIDDEN', 'Cannot claim your own gift');
    }

    // Atomic single-use check.
    if (gift.claimedAt !== null) {
      throw new StoreError(409, 'GIFT_ALREADY_CLAIMED', 'Gift has already been claimed');
    }
    gift.claimedAt = nowMs;
    gift.claimerId = input.claimerId;

    // Dual-reward: +1 bonus attempt & +1 ticket to BOTH sender and claimer.
    const sender = this.getOrCreateUser(gift.senderId, nowMs);
    const claimer = this.getOrCreateUser(input.claimerId, nowMs);

    sender.bonusAttempts += 1;
    sender.ticketsTotal += 1;

    claimer.bonusAttempts += 1;
    claimer.ticketsTotal += 1;

    return {
      ok: true,
      senderBonusGranted: true,
      reward: '+1 попытка',
    };
  }

  async getStats(userId: number): Promise<UserStats> {
    const user = this.getOrCreateUser(userId, this.now());
    return {
      attemptsLeft: this.computeAttemptsLeft(user),
      ticketsTotal: user.ticketsTotal,
      mandarinsPeeled: user.mandarinsPeeled,
      slicesShared: user.slicesShared,
      perfectSpirals: user.perfectSpirals,
      surgeonsCount: user.surgeonsCount,
    };
  }
}
