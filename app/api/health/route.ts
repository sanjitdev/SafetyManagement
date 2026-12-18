/**
 * GET /api/health — liveness probe.
 *
 * The deployment target is Vercel, which wants an endpoint it can poll
 * to decide whether the deployment is up. There was none.
 *
 * ── What it checks ───────────────────────────────────────────────
 *
 * ONE cheap query: `city.findUniqueBySlug` for the seeded city's
 * slug. It proves the whole data path works — the facade (`db`), the
 * transport (Prisma or the dev store), the connection, and the
 * schema. A `SELECT 1` would prove less: it would succeed even if
 * the schema had drifted and the app's own queries would fail.
 *
 * ── The status codes ─────────────────────────────────────────────
 *
 *   200 — the app is up and its data path works.
 *   503 — the app is up but the data path does NOT work. The app
 *         process is alive, so this is a DEPENDENCY failure, not an
 *         app failure, and a liveness probe should keep the process
 *         alive while a readiness probe reports it.
 *
 * A health endpoint that always returns 200 is worse than none: it
 * reports "healthy" while every user-facing request fails.
 *
 * ── What it deliberately does NOT do ─────────────────────────────
 *
 *   - It is UNAUTHENTICATED, because a probe cannot log in. It
 *     therefore exposes nothing sensitive: the store MODE (dev-store
 *     vs postgres) is not a secret — it is already visible in every
 *     route's behaviour — and the city COUNT is a bare number.
 *   - It does not write anything. A probe that mutates is a probe
 *     that can fail destructively.
 *   - It does not run the seed. If the dev store has not been
 *     seeded, the probe reports `unhealthy` with a reason, rather
 *     than silently seeding a database behind a health check.
 *
 * ── The response shape ───────────────────────────────────────────
 *
 *   {
 *     "status": "ok" | "unhealthy",
 *     "store": "dev-store" | "postgres",
 *     "checks": { "database": "ok" | "error" },
 *     "durationMs": 3,
 *     "timestamp": "2026-11-22T06:12:34.567Z"
 *   }
 *
 * The `checks` object is deliberately extensible — a future readiness
 * probe adds `checks.redis` and the shape does not break.
 */

import { NextResponse } from 'next/server';
import { db, isDevStoreMode } from '@/lib/db-switch';

/**
 * The city the probe queries.
 *
 * It is the seeded city's slug, so the query is guaranteed to return
 * a row on a correctly seeded database and `null` on an unseeded one
 * — which is exactly the distinction the probe wants to report.
 */
const PROBE_CITY_SLUG = 'dhaka-north';

/** The probe must not hang a deploy waiting on a slow database. */
const PROBE_TIMEOUT_MS = 5_000;

/**
 * GET /api/health
 *
 * `dynamic` is forced because the result depends on the live database,
 * not on the build. Without it Next would try to statically render the
 * response and cache it, and the probe would report a stale answer.
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  const startedAt = Date.now();
  const store = isDevStoreMode() ? 'dev-store' : 'postgres';

  let database: 'ok' | 'error' = 'ok';
  let reason: string | undefined;

  try {
    // Race the query against a timeout, so a hung database produces a
    // 503 in 5s instead of holding the probe open until the platform
    // gives up on it.
    //
    // The timeout and a genuine "no such city" must be told apart, so
    // the timeout resolves to a sentinel rather than to `null`.
    const TIMED_OUT = Symbol('timed-out');
    const row = await Promise.race([
      db.city.findUniqueBySlug({ where: { slug: PROBE_CITY_SLUG } }),
      new Promise<typeof TIMED_OUT>((resolve) =>
        setTimeout(() => resolve(TIMED_OUT), PROBE_TIMEOUT_MS),
      ),
    ]);

    if (row === TIMED_OUT) {
      database = 'error';
      reason = `database did not answer within ${PROBE_TIMEOUT_MS}ms`;
    } else if (row === null) {
      // The database ANSWERED and reported no such city — the data is
      // missing, not slow. On a dev store this means the seed never
      // ran; on Postgres it means the city row is absent.
      database = 'error';
      reason = `city "${PROBE_CITY_SLUG}" is missing — the database is not seeded`;
    }
  } catch (err) {
    database = 'error';
    reason = err instanceof Error ? err.message : 'database query failed';
  }

  const durationMs = Date.now() - startedAt;
  const healthy = database === 'ok';

  return NextResponse.json(
    {
      status: healthy ? 'ok' : 'unhealthy',
      store,
      checks: { database },
      ...(reason ? { reason } : {}),
      durationMs,
      timestamp: new Date().toISOString(),
    },
    {
      status: healthy ? 200 : 503,
      // A liveness probe must NEVER be cached — a cached 200 is a
      // green light for a deployment that has since broken.
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}
