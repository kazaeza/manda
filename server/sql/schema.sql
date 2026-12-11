-- ============================================================================
-- Mandarin MAX — Zero-PII PostgreSQL DDL & Redis Key Schema
-- ============================================================================
-- COMPLIANCE: Strictly Zero-PII.
-- Only anonymized numeric `max_user_id` (BIGINT) from HMAC-verified initData
-- is stored. NO names, usernames, phone numbers, emails, or chat contents.
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
  max_user_id       BIGINT PRIMARY KEY,
  daily_date        DATE        NOT NULL DEFAULT (NOW() AT TIME ZONE 'UTC')::DATE,
  daily_used        INTEGER     NOT NULL DEFAULT 0 CHECK (daily_used >= 0),
  daily_peels       INTEGER     NOT NULL DEFAULT 0 CHECK (daily_peels >= 0),
  bonus_attempts    INTEGER     NOT NULL DEFAULT 0 CHECK (bonus_attempts >= 0),
  tickets_total     INTEGER     NOT NULL DEFAULT 0 CHECK (tickets_total >= 0),
  mandarins_peeled  INTEGER     NOT NULL DEFAULT 0 CHECK (mandarins_peeled >= 0),
  slices_shared     INTEGER     NOT NULL DEFAULT 0 CHECK (slices_shared >= 0),
  perfect_spirals   INTEGER     NOT NULL DEFAULT 0 CHECK (perfect_spirals >= 0),
  surgeons_count    INTEGER     NOT NULL DEFAULT 0 CHECK (surgeons_count >= 0),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id        UUID        PRIMARY KEY,
  max_user_id       BIGINT      NOT NULL REFERENCES users (max_user_id) ON DELETE CASCADE,
  duration_ms       INTEGER     NOT NULL CHECK (duration_ms >= 8000),
  ideal_spiral      BOOLEAN     NOT NULL DEFAULT FALSE,
  perfection_100    BOOLEAN     NOT NULL DEFAULT FALSE,
  seeds_count       SMALLINT    NOT NULL CHECK (seeds_count BETWEEN 0 AND 7),
  has_golden_slice  BOOLEAN     NOT NULL DEFAULT FALSE,
  slices_left       SMALLINT    NOT NULL DEFAULT 10 CHECK (slices_left BETWEEN 0 AND 10),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_created
  ON sessions (max_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS gifts (
  code              VARCHAR(8)  PRIMARY KEY CHECK (code ~ '^[A-Za-z0-9]{8}$'),
  sender_id         BIGINT      NOT NULL REFERENCES users (max_user_id) ON DELETE CASCADE,
  session_id        UUID        NOT NULL REFERENCES sessions (session_id) ON DELETE CASCADE,
  type              VARCHAR(8)  NOT NULL CHECK (type IN ('slice', 'prank')),
  claimer_id        BIGINT      NULL REFERENCES users (max_user_id) ON DELETE SET NULL,
  claimed_at        TIMESTAMPTZ NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at        TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  -- DB-level enforcement preventing self-claim:
  CONSTRAINT chk_gifts_no_self_claim CHECK (claimer_id IS NULL OR claimer_id <> sender_id)
);

CREATE INDEX IF NOT EXISTS idx_gifts_expires_at
  ON gifts (expires_at);

CREATE INDEX IF NOT EXISTS idx_gifts_sender_id
  ON gifts (sender_id);

-- ============================================================================
-- Redis Key Schema (Production Adapter Reference)
-- ============================================================================
--
-- 1. Per-user sliding/fixed-window rate limiting:
--    Key:   manda:ratelimit:{max_user_id}
--    Type:  STRING (integer counter)
--    TTL:   60 seconds (RATE_LIMIT_WINDOW_MS / 1000)
--    Op:    INCR + EXPIRE NX
--
-- 2. Fast daily attempt counter cache (UTC day):
--    Key:   manda:daily:{max_user_id}:{YYYYMMDD}
--    Type:  HASH { used: int, peels: int }
--    TTL:   172800 seconds (48h)
--
-- 3. Gift token hot cache & atomic single-use lock (7-day TTL = 604800s):
--    Key:   manda:gift:{code}
--    Type:  HASH { sender_id: bigint, session_id: uuid, type: "slice"|"prank", claimed: "0"|"1" }
--    TTL:   604800 seconds (EX 604800)
--    Claim: Atomic Lua script checks:
--             - EXISTS(key)
--             - HGET(key, "sender_id") != claimer_id  (else return 403)
--             - HGET(key, "claimed") == "0"           (else return 409)
--             - HSET(key, "claimed", "1")
--           Followed by transactional Postgres credit (+1 bonus_attempts, +1 tickets_total)
--           for both sender_id and claimer_id.
-- ============================================================================
