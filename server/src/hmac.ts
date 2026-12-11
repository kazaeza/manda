import { createHmac, timingSafeEqual } from 'node:crypto';

export interface ValidatedInitData {
  /** Anonymized numeric MAX user ID (strict Zero-PII: no names, phones, or usernames). */
  userId: number;
  /** True only when authenticated via non-production DEV_BYPASS_HMAC=1. */
  devBypass: boolean;
}

export interface HmacValidationOptions {
  botToken: string;
  devBypassHmac?: boolean;
  nodeEnv?: string;
  devUserId?: number;
  maxAgeSeconds?: number;
  nowSeconds?: number;
}

export class InitDataAuthError extends Error {
  readonly code: string;
  readonly statusCode = 401;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'InitDataAuthError';
    this.code = code;
  }
}

const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
const DEFAULT_MAX_AGE_SECONDS = 86_400; // 24 hours

function extractNumericUserId(rawUserJson: string | null): number {
  if (!rawUserJson) {
    throw new InitDataAuthError('MISSING_USER', 'Missing user payload in initData');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawUserJson);
  } catch {
    throw new InitDataAuthError('INVALID_USER_JSON', 'Malformed user JSON in initData');
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('id' in parsed) ||
    typeof (parsed as { id: unknown }).id !== 'number'
  ) {
    throw new InitDataAuthError('INVALID_USER_ID', 'Numeric user.id is required');
  }

  const userId = (parsed as { id: number }).id;
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new InitDataAuthError('INVALID_USER_ID', 'user.id must be a positive safe integer');
  }

  // Strict Zero-PII: return only the numeric user.id and discard everything else.
  return userId;
}

/**
 * Validates `X-Max-Init-Data` per MAX WebApp HMAC-SHA256 specification.
 *
 * Security properties:
 * - Uses `crypto.timingSafeEqual` for constant-time hash comparison.
 * - Extracts ONLY numeric `user.id` (Zero-PII).
 * - `DEV_BYPASS_HMAC=1` is strictly ignored when `NODE_ENV === 'production'`.
 */
export function validateMaxInitData(
  rawInitData: string | undefined,
  options: HmacValidationOptions,
): ValidatedInitData {
  const isProd = options.nodeEnv === 'production';
  const allowDevBypass = Boolean(options.devBypassHmac) && !isProd;

  if (allowDevBypass) {
    if (!rawInitData || rawInitData === 'dev') {
      const fallbackId = options.devUserId ?? 999_001;
      if (!Number.isSafeInteger(fallbackId) || fallbackId <= 0) {
        throw new InitDataAuthError('INVALID_DEV_USER_ID', 'Invalid dev user ID');
      }
      return { userId: fallbackId, devBypass: true };
    }
    const params = new URLSearchParams(rawInitData);
    const userId = extractNumericUserId(params.get('user'));
    return { userId, devBypass: true };
  }

  if (!rawInitData || typeof rawInitData !== 'string' || rawInitData.trim() === '') {
    throw new InitDataAuthError('MISSING_INIT_DATA', 'Missing X-Max-Init-Data header');
  }

  if (!options.botToken) {
    throw new InitDataAuthError('SERVER_MISCONFIGURED', 'MAX_BOT_TOKEN is not configured');
  }

  const params = new URLSearchParams(rawInitData);
  const hashHex = params.get('hash');
  if (!hashHex || !HEX_SHA256_RE.test(hashHex)) {
    throw new InitDataAuthError('INVALID_HASH', 'Missing or malformed initData hash');
  }

  const maxAge = options.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS;
  const authDateRaw = params.get('auth_date');
  if (maxAge > 0 && authDateRaw !== null) {
    const authDate = Number(authDateRaw);
    const nowSec = options.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (!Number.isFinite(authDate) || authDate <= 0 || nowSec - authDate > maxAge) {
      throw new InitDataAuthError('EXPIRED_INIT_DATA', 'initData auth_date is invalid or expired');
    }
  }

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key === 'hash') continue;
    pairs.push(`${key}=${value}`);
  }
  pairs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const dataCheckString = pairs.join('\n');

  const secretKey = createHmac('sha256', 'WebAppData').update(options.botToken).digest();
  const expectedHash = createHmac('sha256', secretKey).update(dataCheckString).digest();
  const actualHash = Buffer.from(hashHex, 'hex');

  if (expectedHash.length !== actualHash.length || !timingSafeEqual(expectedHash, actualHash)) {
    throw new InitDataAuthError('INVALID_SIGNATURE', 'initData HMAC signature mismatch');
  }

  const userId = extractNumericUserId(params.get('user'));
  return { userId, devBypass: false };
}

/**
 * Signs a MAX WebApp initData payload for testing and local verification.
 */
export function signMaxInitData(
  userId: number,
  botToken: string,
  authDate: number = Math.floor(Date.now() / 1000),
): string {
  const params = new URLSearchParams();
  params.set('auth_date', String(authDate));
  params.set('user', JSON.stringify({ id: userId }));

  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    pairs.push(`${key}=${value}`);
  }
  pairs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const secretKey = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const hash = createHmac('sha256', secretKey).update(pairs.join('\n')).digest('hex');
  params.set('hash', hash);
  return params.toString();
}
