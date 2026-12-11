import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../dist/index.js';
import { signMaxInitData, validateMaxInitData, InitDataAuthError } from '../dist/hmac.js';

const BOT_TOKEN = 'test-max-bot-token-123456';
const BASE62_8_RE = /^[A-Za-z0-9]{8}$/;

async function startTestServer(config = {}) {
  const { server, store } = createApp({
    botToken: BOT_TOKEN,
    botUsername: 'mandarin_test_bot',
    nodeEnv: 'test',
    devBypassHmac: false,
    rateLimitMax: 200,
    ...config,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { server, store, baseUrl };
}

async function apiFetch(baseUrl, path, { method = 'GET', initData, body } = {}) {
  const headers = {};
  if (initData !== undefined) {
    headers['X-Max-Init-Data'] = initData;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, headers: res.headers, json };
}

describe('Mandarin MAX Zero-PII Backend', () => {
  let server;
  let baseUrl;

  before(async () => {
    const started = await startTestServer();
    server = started.server;
    baseUrl = started.baseUrl;
  });

  after(async () => {
    await new Promise((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  describe('HMAC X-Max-Init-Data authentication & Zero-PII', () => {
    it('accepts valid HMAC-SHA256 initData and extracts only numeric user.id', async () => {
      const initData = signMaxInitData(10001, BOT_TOKEN);
      const validated = validateMaxInitData(initData, { botToken: BOT_TOKEN });
      assert.deepEqual(validated, { userId: 10001, devBypass: false });

      const res = await apiFetch(baseUrl, '/api/stats', { initData });
      assert.equal(res.status, 200);
      assert.equal(res.json.attemptsLeft, 3);
    });

    it('rejects missing, malformed, or tampered initData with 401', async () => {
      const missing = await apiFetch(baseUrl, '/api/stats');
      assert.equal(missing.status, 401);
      assert.equal(missing.json.error, 'MISSING_INIT_DATA');

      const valid = signMaxInitData(10002, BOT_TOKEN);
      const tampered = valid.replace('10002', '99999');
      const badSig = await apiFetch(baseUrl, '/api/stats', { initData: tampered });
      assert.equal(badSig.status, 401);
      assert.equal(badSig.json.error, 'INVALID_SIGNATURE');

      const wrongToken = signMaxInitData(10002, 'wrong-bot-token');
      const wrongSig = await apiFetch(baseUrl, '/api/stats', { initData: wrongToken });
      assert.equal(wrongSig.status, 401);
      assert.equal(wrongSig.json.error, 'INVALID_SIGNATURE');
    });

    it('strictly ignores DEV_BYPASS_HMAC=1 when NODE_ENV=production', () => {
      assert.throws(
        () =>
          validateMaxInitData('dev', {
            botToken: BOT_TOKEN,
            devBypassHmac: true,
            nodeEnv: 'production',
          }),
        (err) => err instanceof InitDataAuthError && err.statusCode === 401,
      );
    });
  });

  describe('POST /api/session/complete & anti-fraud', () => {
    it('rejects durationMs < 8000 with 400 ANTI_FRAUD_TOO_FAST', async () => {
      const initData = signMaxInitData(20001, BOT_TOKEN);
      const res = await apiFetch(baseUrl, '/api/session/complete', {
        method: 'POST',
        initData,
        body: { durationMs: 7999, idealSpiral: true, perfection100: true },
      });
      assert.equal(res.status, 400);
      assert.equal(res.json.error, 'ANTI_FRAUD_TOO_FAST');

      // Ensure failed anti-fraud attempt did not consume a daily attempt
      const stats = await apiFetch(baseUrl, '/api/stats', { initData });
      assert.equal(stats.json.attemptsLeft, 3);
    });

    it('completes valid session, guarantees Golden Slice on 1st mandarin of day, and updates stats', async () => {
      const initData = signMaxInitData(20002, BOT_TOKEN);
      const res = await apiFetch(baseUrl, '/api/session/complete', {
        method: 'POST',
        initData,
        body: { durationMs: 12400, idealSpiral: true, perfection100: true },
      });

      assert.equal(res.status, 200);
      assert.ok(typeof res.json.sessionId === 'string' && res.json.sessionId.length > 0);
      assert.ok(
        Number.isInteger(res.json.seedsCount) &&
          res.json.seedsCount >= 0 &&
          res.json.seedsCount <= 7,
      );
      assert.equal(res.json.hasGoldenSlice, true);
      assert.equal(res.json.ticketsTotal, 2); // +1 Golden Slice +1 100% perfection
      assert.equal(res.json.slicesLeft, 10);
      assert.ok(typeof res.json.predictionText === 'string' && res.json.predictionText.length > 0);

      const stats = await apiFetch(baseUrl, '/api/stats', { initData });
      assert.equal(stats.status, 200);
      assert.deepEqual(stats.json, {
        attemptsLeft: 2,
        ticketsTotal: 2,
        mandarinsPeeled: 1,
        slicesShared: 0,
        perfectSpirals: 1,
        surgeonsCount: 1,
      });
    });
  });

  describe('Gift creation, base62 code format, self-claim blocking, double-claim & dual-reward', () => {
    it('creates 8-char base62 slice & prank gifts and enforces 10-slice session limit', async () => {
      const senderInit = signMaxInitData(30001, BOT_TOKEN);
      const sessionRes = await apiFetch(baseUrl, '/api/session/complete', {
        method: 'POST',
        initData: senderInit,
        body: { durationMs: 9500, idealSpiral: false, perfection100: false },
      });
      assert.equal(sessionRes.status, 200);
      const { sessionId } = sessionRes.json;

      // Create 10 slice gifts
      for (let i = 0; i < 10; i++) {
        const giftRes = await apiFetch(baseUrl, '/api/gift/create', {
          method: 'POST',
          initData: senderInit,
          body: { sessionId, type: 'slice' },
        });
        assert.equal(giftRes.status, 200);
        assert.match(giftRes.json.code, BASE62_8_RE);
        assert.equal(
          giftRes.json.deepLink,
          `https://max.ru/mandarin_test_bot?startapp=d${giftRes.json.code}`,
        );
      }

      // 11th slice must fail with 409 NO_SLICES_LEFT
      const eleventh = await apiFetch(baseUrl, '/api/gift/create', {
        method: 'POST',
        initData: senderInit,
        body: { sessionId, type: 'slice' },
      });
      assert.equal(eleventh.status, 409);
      assert.equal(eleventh.json.error, 'NO_SLICES_LEFT');

      // Prank gift still works and uses 'p' prefix
      const prankRes = await apiFetch(baseUrl, '/api/gift/create', {
        method: 'POST',
        initData: senderInit,
        body: { sessionId, type: 'prank' },
      });
      assert.equal(prankRes.status, 200);
      assert.match(prankRes.json.code, BASE62_8_RE);
      assert.equal(
        prankRes.json.deepLink,
        `https://max.ru/mandarin_test_bot?startapp=p${prankRes.json.code}`,
      );
    });

    it('strictly blocks self-claim (403), credits +1 to BOTH sender and claimer, and blocks double-claim (409)', async () => {
      const senderInit = signMaxInitData(40001, BOT_TOKEN);
      const claimerInit = signMaxInitData(40002, BOT_TOKEN);
      const thirdUserInit = signMaxInitData(40003, BOT_TOKEN);

      const sessionRes = await apiFetch(baseUrl, '/api/session/complete', {
        method: 'POST',
        initData: senderInit,
        body: { durationMs: 10000, idealSpiral: false, perfection100: false },
      });
      assert.equal(sessionRes.status, 200);

      // Sender now has 2 attemptsLeft and 1 ticket (1st mandarin of day guaranteed golden)
      const senderBefore = await apiFetch(baseUrl, '/api/stats', { initData: senderInit });
      assert.equal(senderBefore.json.attemptsLeft, 2);
      assert.equal(senderBefore.json.ticketsTotal, 1);

      const giftRes = await apiFetch(baseUrl, '/api/gift/create', {
        method: 'POST',
        initData: senderInit,
        body: { sessionId: sessionRes.json.sessionId, type: 'slice' },
      });
      assert.equal(giftRes.status, 200);
      const { code } = giftRes.json;

      // 1. Self-claim must be blocked with 403
      const selfClaim = await apiFetch(baseUrl, '/api/gift/claim', {
        method: 'POST',
        initData: senderInit,
        body: { code, type: 'slice' },
      });
      assert.equal(selfClaim.status, 403);
      assert.equal(selfClaim.json.error, 'SELF_CLAIM_FORBIDDEN');

      // 2. Friend claim succeeds and credits BOTH sender and claimer
      const claimRes = await apiFetch(baseUrl, '/api/gift/claim', {
        method: 'POST',
        initData: claimerInit,
        body: { code, type: 'slice' },
      });
      assert.equal(claimRes.status, 200);
      assert.deepEqual(claimRes.json, {
        ok: true,
        senderBonusGranted: true,
        reward: '+1 попытка',
      });

      const senderAfter = await apiFetch(baseUrl, '/api/stats', { initData: senderInit });
      assert.equal(senderAfter.json.attemptsLeft, 3); // 2 + 1 bonus
      assert.equal(senderAfter.json.ticketsTotal, 2); // 1 + 1 bonus

      const claimerAfter = await apiFetch(baseUrl, '/api/stats', { initData: claimerInit });
      assert.equal(claimerAfter.json.attemptsLeft, 4); // 3 daily + 1 bonus
      assert.equal(claimerAfter.json.ticketsTotal, 1); // 0 + 1 bonus

      // 3. Double-claim (by same claimer or a third user) must be rejected with 409
      const doubleClaimSame = await apiFetch(baseUrl, '/api/gift/claim', {
        method: 'POST',
        initData: claimerInit,
        body: { code, type: 'slice' },
      });
      assert.equal(doubleClaimSame.status, 409);
      assert.equal(doubleClaimSame.json.error, 'GIFT_ALREADY_CLAIMED');

      const doubleClaimOther = await apiFetch(baseUrl, '/api/gift/claim', {
        method: 'POST',
        initData: thirdUserInit,
        body: { code, type: 'slice' },
      });
      assert.equal(doubleClaimOther.status, 409);
      assert.equal(doubleClaimOther.json.error, 'GIFT_ALREADY_CLAIMED');
    });
  });

  describe('Rate limiting', () => {
    it('returns 429 when per-user rate limit is exceeded', async () => {
      const limited = await startTestServer({ rateLimitMax: 2, rateLimitWindowMs: 60_000 });
      try {
        const initData = signMaxInitData(50001, BOT_TOKEN);
        const r1 = await apiFetch(limited.baseUrl, '/api/stats', { initData });
        const r2 = await apiFetch(limited.baseUrl, '/api/stats', { initData });
        const r3 = await apiFetch(limited.baseUrl, '/api/stats', { initData });
        assert.equal(r1.status, 200);
        assert.equal(r2.status, 200);
        assert.equal(r3.status, 429);
        assert.equal(r3.json.error, 'RATE_LIMITED');
      } finally {
        await new Promise((resolve, reject) =>
          limited.server.close((err) => (err ? reject(err) : resolve())),
        );
      }
    });
  });
});
