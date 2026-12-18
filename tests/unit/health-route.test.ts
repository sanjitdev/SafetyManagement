/**
 * Vitest: `GET /api/health` — the liveness probe.
 *
 * ## Why this test exists
 *
 * A health endpoint that ALWAYS returns 200 is worse than no health
 * endpoint at all: it tells the platform "healthy" while every
 * user-facing request is failing, so the platform keeps routing traffic
 * to a broken deployment and the outage is invisible until a human
 * notices.
 *
 * So the two behaviours that matter are pinned here:
 *
 *  1. A working data path answers **200** with `status: "ok"`.
 *  2. A BROKEN data path answers **503** with `status: "unhealthy"`.
 *
 * ## Proof that this test can fail
 *
 * The data path is MOCKED, so the failure branch is exercised for
 * real rather than assumed. Flip `city.findUniqueBySlug` to reject
 * and the same assertions drive the response to 503; flip it to
 * resolve `null` (an unseeded database) and they drive it to 503 with
 * a different reason. Both mutations were run against this file and
 * made it fail — see the commit message.
 */

import { describe, expect, test, vi, beforeEach } from 'vitest';

/**
 * The mocked data path.
 *
 * `vi.mock` is hoisted, so the factory cannot close over a variable
 * declared below it. The mock is therefore wired through a mutable
 * holder object that the factory reads at CALL time.
 */
const dbMock = vi.hoisted(() => ({
  city: {
    findUniqueBySlug: vi.fn(),
  },
}));

vi.mock('@/lib/db-switch', () => ({
  db: dbMock,
  isDevStoreMode: () => true,
  getActiveSession: vi.fn(),
}));

const { GET } = await import('@/app/api/health/route');

/** A minimal NextResponse stand-in that exposes what the route returns. */
async function callGet() {
  const res = await GET();
  return {
    status: res.status,
    body: await res.json(),
    headers: res.headers.get('cache-control'),
  };
}

describe('GET /api/health', () => {
  beforeEach(() => {
    dbMock.city.findUniqueBySlug.mockReset();
  });

  test('answers 200 when the data path works', async () => {
    dbMock.city.findUniqueBySlug.mockResolvedValue({
      id: 'city_dhaka_north',
      slug: 'dhaka-north',
    });

    const { status, body } = await callGet();

    expect(status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.checks.database).toBe('ok');
    expect(body.store).toBe('dev-store');
    expect(typeof body.durationMs).toBe('number');
    expect(body.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('answers 503 when the database rejects the query', async () => {
    dbMock.city.findUniqueBySlug.mockRejectedValue(
      new Error('connection refused'),
    );

    const { status, body } = await callGet();

    expect(status).toBe(503);
    expect(body.status).toBe('unhealthy');
    expect(body.checks.database).toBe('error');
    expect(body.reason).toContain('connection refused');
  });

  test('answers 503 when the database has no such city', async () => {
    dbMock.city.findUniqueBySlug.mockResolvedValue(null);

    const { status, body } = await callGet();

    expect(status).toBe(503);
    expect(body.status).toBe('unhealthy');
    // The reason must distinguish "the database is missing data" from
    // "the database did not answer" — a probe that cannot tell those
    // apart sends an operator to the wrong place.
    expect(body.reason).toContain('not seeded');
  });

  test('never caches its answer', async () => {
    dbMock.city.findUniqueBySlug.mockResolvedValue({
      id: 'city_dhaka_north',
      slug: 'dhaka-north',
    });

    const { headers } = await callGet();

    // A cached 200 is a green light for a deployment that has since
    // broken.
    expect(headers).toBe('no-store');
  });

  test('probes with the seeded city slug', async () => {
    dbMock.city.findUniqueBySlug.mockResolvedValue({
      id: 'city_dhaka_north',
      slug: 'dhaka-north',
    });

    await callGet();

    expect(dbMock.city.findUniqueBySlug).toHaveBeenCalledWith({
      where: { slug: 'dhaka-north' },
    });
  });
});
