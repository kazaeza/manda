import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { InitDataAuthError, validateMaxInitData } from './hmac.js';
import {
  InMemoryMandarinStore,
  StoreError,
  type GiftType,
  type MandarinStore,
} from './store.js';

export interface AppConfig {
  botToken?: string;
  botUsername?: string;
  corsOrigin?: string;
  devBypassHmac?: boolean;
  nodeEnv?: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  store?: MandarinStore;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_BODY_BYTES = 16 * 1024;

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function applyCorsHeaders(res: ServerResponse, corsOrigin: string): void {
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Max-Init-Data');
  res.setHeader('Access-Control-Max-Age', '86400');
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new StoreError(413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 16KB limit');
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new StoreError(400, 'INVALID_JSON', 'Malformed JSON request body');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new StoreError(400, 'INVALID_BODY', 'JSON body must be an object');
  }

  return parsed as Record<string, unknown>;
}

function isGiftType(value: unknown): value is GiftType {
  return value === 'slice' || value === 'prank';
}

export function createApp(config: AppConfig = {}): {
  server: http.Server;
  store: MandarinStore;
} {
  const botToken = config.botToken ?? process.env.MAX_BOT_TOKEN ?? '';
  const botUsername = config.botUsername ?? process.env.MAX_BOT_USERNAME ?? 'mandarin_max_bot';
  const corsOrigin = config.corsOrigin ?? process.env.CORS_ORIGIN ?? '*';
  const nodeEnv = config.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const devBypassHmac =
    config.devBypassHmac ?? process.env.DEV_BYPASS_HMAC === '1';
  const rateLimitMax =
    config.rateLimitMax ?? Number(process.env.RATE_LIMIT_MAX ?? 60);
  const rateLimitWindowMs =
    config.rateLimitWindowMs ?? Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);

  const store = config.store ?? new InMemoryMandarinStore({ botUsername });
  const rateBuckets = new Map<number, RateBucket>();

  function checkRateLimit(userId: number): number | null {
    const now = Date.now();
    const existing = rateBuckets.get(userId);
    if (!existing || existing.resetAt <= now) {
      rateBuckets.set(userId, { count: 1, resetAt: now + rateLimitWindowMs });
      return null;
    }
    if (existing.count >= rateLimitMax) {
      return Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    }
    existing.count += 1;
    return null;
  }

  const server = http.createServer(async (req, res) => {
    applyCorsHeaders(res, corsOrigin);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'GET' && path === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }

    if (!path.startsWith('/api/')) {
      sendJson(res, 404, { error: 'NOT_FOUND', message: 'Route not found' });
      return;
    }

    try {
      const rawInitData = req.headers['x-max-init-data'];
      const headerValue = Array.isArray(rawInitData) ? rawInitData[0] : rawInitData;

      const { userId } = validateMaxInitData(headerValue, {
        botToken,
        devBypassHmac,
        nodeEnv,
      });

      const retryAfterSec = checkRateLimit(userId);
      if (retryAfterSec !== null) {
        sendJson(
          res,
          429,
          { error: 'RATE_LIMITED', message: 'Too many requests' },
          { 'Retry-After': String(retryAfterSec) },
        );
        return;
      }

      if (req.method === 'GET' && path === '/api/stats') {
        const stats = await store.getStats(userId);
        sendJson(res, 200, stats);
        return;
      }

      if (req.method === 'POST' && path === '/api/session/complete') {
        const body = await readJsonBody(req);
        if (
          typeof body.durationMs !== 'number' ||
          typeof body.idealSpiral !== 'boolean' ||
          typeof body.perfection100 !== 'boolean'
        ) {
          throw new StoreError(
            400,
            'INVALID_SESSION_PAYLOAD',
            'Expected { durationMs: number, idealSpiral: boolean, perfection100: boolean }',
          );
        }

        const result = await store.completeSession({
          userId,
          durationMs: body.durationMs,
          idealSpiral: body.idealSpiral,
          perfection100: body.perfection100,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && path === '/api/gift/create') {
        const body = await readJsonBody(req);
        if (typeof body.sessionId !== 'string' || !body.sessionId || !isGiftType(body.type)) {
          throw new StoreError(
            400,
            'INVALID_GIFT_CREATE_PAYLOAD',
            'Expected { sessionId: string, type: "slice" | "prank" }',
          );
        }

        const result = await store.createGift({
          userId,
          sessionId: body.sessionId,
          type: body.type,
        });
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && path === '/api/gift/claim') {
        const body = await readJsonBody(req);
        if (typeof body.code !== 'string' || !isGiftType(body.type)) {
          throw new StoreError(
            400,
            'INVALID_GIFT_CLAIM_PAYLOAD',
            'Expected { code: string, type: "slice" | "prank" }',
          );
        }

        const result = await store.claimGift({
          claimerId: userId,
          code: body.code,
          type: body.type,
        });
        sendJson(res, 200, result);
        return;
      }

      sendJson(res, 404, { error: 'NOT_FOUND', message: 'API endpoint not found' });
    } catch (err) {
      if (err instanceof InitDataAuthError) {
        sendJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      if (err instanceof StoreError) {
        sendJson(res, err.statusCode, { error: err.code, message: err.message });
        return;
      }
      sendJson(res, 500, { error: 'INTERNAL_ERROR', message: 'Internal server error' });
    }
  });

  return { server, store };
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const port = Number(process.env.PORT ?? 3001);
  const host = process.env.HOST ?? '0.0.0.0';
  const { server } = createApp();
  server.listen(port, host, () => {
    console.log(`Mandarin MAX Zero-PII backend listening on http://${host}:${port}`);
  });
}
