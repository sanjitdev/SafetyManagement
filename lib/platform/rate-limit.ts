/**
 * Rate limiting (lib/platform/rate-limit.ts).
 *
 * PLAT-REQ-008: max 1 req/sec per (actor_id, ticket_id); 429 with retry-after.
 *
 * v1 implementation: in-process token bucket keyed by (actor, ticket). This
 * is sufficient for single-instance Next.js. v1.1 swap to a Postgres-backed
 * or Redis-backed limiter if multi-instance deployment shows cross-instance
 * drift.
 *
 * TWO SEPARATE CONCERNS, TWO SEPARATE LIMITS
 * ------------------------------------------
 * This module used to carry a single limit that conflated two unrelated
 * things, and the conflation was a live production bug:
 *
 *   1. BURST — "do not let one caller spray requests in a tight loop".
 *      This is a request-rate limit, and it belongs to the CALLER
 *      (the IP, for endpoints with no other identity).
 *
 *   2. BRUTE FORCE — "do not let one account be guessed repeatedly".
 *      This is a credential-guessing limit, and it belongs to the
 *      ACCOUNT (the phone number).
 *
 * The old code charged the burst bucket on EVERY login — success or
 * failure — and keyed it on the client IP alone. Two consequences:
 *
 *   - **A successful login could be refused.** The bucket had capacity 4
 *     in dev and **1 in production**, so the fifth legitimate user behind
 *     a shared NAT (an office, a campus, a mobile carrier) was answered
 *     `429 rate_limited` — with correct credentials. Production was worse
 *     than dev: a single user double-submitting the login form was
 *     locked out for a second.
 *
 *   - **One user's failures locked out a whole office.** The lockout map
 *     was keyed `login:${ip}` as well, so five wrong passwords from one
 *     workstation locked every user behind that IP for ten minutes.
 *
 * The fix separates the two:
 *
 *   - The **burst** bucket is charged only when the caller has an IP.
 *     It is NOT charged on a successful authentication — a correct
 *     credential is not abuse. (`chargeFailure` is the seam.)
 *   - The **brute-force** bucket is keyed per identifier
 *     (`login:<phone>`), so one account's failures cannot lock out the
 *     rest of the NAT. This is the phone-keyed throttle ADR-009 deferred
 *     to v1.1.
 *
 * The `unknown` IP fallback is deliberately NOT used as a bucket key: a
 * shared literal key is exactly the failure mode above, and every
 * request without a resolvable IP would land in one bucket. Instead the
 * bucket key carries a per-request identity, so an unknown-IP caller is
 * still limited (one bucket per caller) without sharing.
 */

interface Bucket {
  tokens: number;
  lastRefill: number;
}

const buckets = new Map<string, Bucket>();

// PLAT-REQ-008: max 1 req/sec per (actor, ticket) in production.
// In dev mode we widen the burst to absorb React strict mode's
// double-invocation of useEffect, which otherwise causes 429s on
// first page load. The steady-state refill rate is unchanged.
const IS_DEV = process.env.NODE_ENV !== 'production';
const RATE = 1; // tokens per second
const CAPACITY = IS_DEV ? 4 : 1; // burst capacity

/**
 * The burst capacity for the FAILED-ATTEMPT limit.
 *
 * This is separate from the request-burst capacity above because the
 * two answer different questions:
 *
 *   - The request-burst limit asks "is this caller hammering the
 *     endpoint?" — a request-rate question.
 *   - The failed-attempt limit asks "is this account being guessed?"
 *     — a credential-guessing question, and the right answer to it is
 *     to lock the ACCOUNT, not the address.
 *
 * A brute-force burst of 10 failures lets an attacker try ten guesses
 * in a second before the window closes, which is still far too many for
 * a human-chosen password, and the account lockout (5 failures → 10
 * minutes) is the real backstop. This number only decides how many
 * failures are tolerated in the SAME instant.
 */
const FAILURE_BURST = IS_DEV ? 10 : 5;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

export function rateLimit(key: string): RateLimitResult {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { tokens: CAPACITY, lastRefill: now };
    buckets.set(key, bucket);
  } else {
    const elapsed = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(CAPACITY, bucket.tokens + elapsed * RATE);
    bucket.lastRefill = now;
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true, retryAfterMs: 0 };
  }
  const retryAfterMs = Math.ceil(((1 - bucket.tokens) / RATE) * 1000);
  return { allowed: false, retryAfterMs };
}

/**
 * Charge the FAILED-ATTEMPT bucket for `key`.
 *
 * Called once per FAILED authentication, never on success. The key is
 * the account identifier (`login:<phone>`), so one account being
 * guessed cannot lock out the other users behind the same NAT.
 *
 * Returns the same shape as `rateLimit` so a route can answer 429 with
 * a `Retry-After` header without branching.
 */
export function chargeFailure(key: string): RateLimitResult {
  const now = Date.now();
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = { tokens: FAILURE_BURST, lastRefill: now };
    buckets.set(key, bucket);
  } else {
    const elapsed = (now - bucket.lastRefill) / 1000;
    bucket.tokens = Math.min(FAILURE_BURST, bucket.tokens + elapsed * RATE);
    bucket.lastRefill = now;
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { allowed: true, retryAfterMs: 0 };
  }
  const retryAfterMs = Math.ceil(((1 - bucket.tokens) / RATE) * 1000);
  return { allowed: false, retryAfterMs };
}

/**
 * The bucket key for a caller whose IP could not be resolved.
 *
 * The old code fell back to the literal `'unknown'`, which put EVERY
 * request without a resolvable IP into one shared bucket — the exact
 * "one user's traffic locks out everyone" failure the limit was
 * supposed to prevent.
 *
 * The fallback is now derived from whatever per-request identity the
 * route has (a session id, a user agent, a phone number). When a route
 * has NO per-request identity at all, it should not use this module's
 * IP-keyed burst limit — see `resolveClientKey`.
 */
export function unknownIpBucketKey(fallbackIdentity: string): string {
  return `unknown-ip:${fallbackIdentity}`;
}

/**
 * Resolve the bucket key for a request.
 *
 * Returns `null` when there is no usable per-caller identity, which
 * means "do not apply the IP-keyed burst limit to this request". The
 * caller is expected to fall back to an identifier-keyed limit (e.g.
 * the phone number for a login) rather than to a shared bucket.
 */
export function resolveClientKey(
  ip: string | null | undefined,
  fallbackIdentity: string | null | undefined,
): string | null {
  if (ip && ip !== 'unknown') return ip;
  if (fallbackIdentity) return unknownIpBucketKey(fallbackIdentity);
  return null;
}

/** Test helper — wipes the in-process state. */
export function _resetRateLimits(): void {
  buckets.clear();
}
