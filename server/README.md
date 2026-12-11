# Mandarin MAX — Zero-PII Backend (`server/`)

Lightweight, zero-dependency Node.js 22 (`>=22.17.0`) HTTP + TypeScript (ESM) backend for the **«Мандарин MAX»** Mini App.

## Architecture

- **Strict Zero-PII**: Only the anonymized numeric `user.id` extracted from HMAC-SHA256 verified `X-Max-Init-Data` is processed and stored. No names, usernames, phone numbers, emails, or chat contents are ever persisted.
- **Pure Node 22 Native HTTP + TypeScript**: Zero runtime dependencies; TypeScript (`src/*.ts`) compiles cleanly to ESM (`dist/*.js`) and runs on Node 22.17+.
- **Abstract Storage (`MandarinStore`)**:
  - `InMemoryMandarinStore` (`src/store.ts`): Standalone zero-setup store for local dev and automated `node --test` runs.
  - Production SQL + Redis schema (`sql/schema.sql`): Ready for Postgres + Redis adapters implementing `MandarinStore`.
- **Anti-Fraud & Security**:
  - Constant-time `crypto.timingSafeEqual` HMAC-SHA256 validation (`src/hmac.ts`).
  - `DEV_BYPASS_HMAC=1` strictly gated off when `NODE_ENV=production`.
  - `durationMs >= 8000` anti-fraud check on `POST /api/session/complete`.
  - Atomic single-use 8-char base62 `[A-Za-z0-9]` gift codes with 7-day TTL.
  - Strict self-claim blocking (`claimerId === senderId` -> `403`).
  - Per-user rate limiting & configurable CORS.

## API Endpoints

All `/api/*` routes require the `X-Max-Init-Data` header.

| Method | Path | Body | Response |
|---|---|---|---|
| `GET` | `/health` | — | `{ ok: true }` |
| `POST` | `/api/session/complete` | `{ durationMs, idealSpiral, perfection100 }` | `{ sessionId, seedsCount, hasGoldenSlice, ticketsTotal, predictionText, slicesLeft }` |
| `POST` | `/api/gift/create` | `{ sessionId, type: "slice" \| "prank" }` | `{ code, deepLink }` |
| `POST` | `/api/gift/claim` | `{ code, type: "slice" \| "prank" }` | `{ ok: true, senderBonusGranted: true, reward: "+1 попытка" }` |
| `GET` | `/api/stats` | — | `{ attemptsLeft, ticketsTotal, mandarinsPeeled, slicesShared, perfectSpirals, surgeonsCount }` |

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3001` | HTTP listen port |
| `HOST` | `0.0.0.0` | HTTP listen host |
| `MAX_BOT_TOKEN` | *(required in prod)* | MAX Bot token used to verify `X-Max-Init-Data` HMAC-SHA256 |
| `MAX_BOT_USERNAME` | `mandarin_max_bot` | Bot username used in generated `https://max.ru/<bot>?startapp=...` links |
| `CORS_ORIGIN` | `*` | Allowed `Access-Control-Allow-Origin` (set to frontend origin in prod) |
| `RATE_LIMIT_MAX` | `60` | Max requests per user per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window in milliseconds |
| `DEV_BYPASS_HMAC` | `0` | Set to `1` for local dev without MAX container (**automatically ignored if `NODE_ENV=production`**) |
| `NODE_ENV` | `development` | Set to `production` in production |

## Running & Testing Locally

```bash
# Build TypeScript -> dist/
npm --prefix server run build

# Run test suite (zero external dependencies)
node --test server/test/api.test.mjs

# Start in local dev mode (with HMAC bypass)
DEV_BYPASS_HMAC=1 node server/dist/index.js

# Start in production
NODE_ENV=production MAX_BOT_TOKEN="<your-bot-token>" CORS_ORIGIN="https://app.example.ru" node server/dist/index.js
```

## Critical Production Deploy Requirement: NUC MinTsifry CA Certificates

> **WARNING:**
> If the backend makes outbound HTTPS requests to `platform-api.max.ru` (for example, to send bot notifications when a friend eats a slice), standard Linux CA bundles do **not** trust Russian National Certification Authority (НУЦ Минцифры) certificates by default. Without installing them, Node/OpenSSL will fail with `certificate signed by unknown authority` / `UNABLE_TO_VERIFY_LEAF_SIGNATURE`.

Install the **NUC MinTsifry root and intermediate CA certificates** into the system trust store before starting the service:

### Ubuntu / Debian

```bash
sudo apt-get update && sudo apt-get install -y ca-certificates curl openssl

# Download NUC MinTsifry Root & Intermediate CA certificates (official Gosuslugi mirror)
sudo curl -fsSL https://gu-st.ru/content/Other/doc/russian_trusted_root_ca.cer -o /usr/local/share/ca-certificates/russian_trusted_root_ca.crt
sudo curl -fsSL https://gu-st.ru/content/Other/doc/russian_trusted_sub_ca.cer -o /usr/local/share/ca-certificates/russian_trusted_sub_ca.crt

# Rebuild the system CA bundle
sudo update-ca-certificates

# Verify TLS trust against platform-api.max.ru
openssl s_client -connect platform-api.max.ru:443 -servername platform-api.max.ru </dev/null 2>/dev/null | grep "Verify return code"
# Expected: Verify return code: 0 (ok)
```

### Alpine Linux (Docker)

```sh
apk add --no-cache ca-certificates curl openssl
curl -fsSL https://gu-st.ru/content/Other/doc/russian_trusted_root_ca.cer -o /usr/local/share/ca-certificates/russian_trusted_root_ca.crt
curl -fsSL https://gu-st.ru/content/Other/doc/russian_trusted_sub_ca.cer -o /usr/local/share/ca-certificates/russian_trusted_sub_ca.crt
update-ca-certificates
```

> Note for Node.js: If Node is started without `--use-system-ca` (or `NODE_EXTRA_CA_CERTS`), also pass:
> ```bash
> NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt node server/src/index.ts
> ```
