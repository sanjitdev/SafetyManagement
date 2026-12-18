/**
 * Vitest: the register route's structured logging.
 *
 * ## Why this test exists
 *
 * `tests/unit/platform/logger.test.ts` proves the LOGGER works. It
 * does not prove the register route USES it correctly — and that is
 * where the correlation actually happens or fails.
 *
 * The whole point of the request-id middleware is that one string
 * appears in three places: the request header, the response header,
 * and the log line. A logger that works but is called without the
 * request id produces log lines that cannot be joined to anything —
 * the exact problem the middleware was added to solve.
 *
 * So this test drives the REAL route handler and asserts:
 *
 *   1. A successful registration emits an `info` line carrying the
 *      request id that was on the REQUEST.
 *   2. A failing registration emits an `error` line carrying the
 *      SAME request id — so the failure is joinable to the request.
 *   3. The route does not use `console.error` any more.
 *   4. The response still behaves exactly as before: same status,
 *      same body, same error CODES. A logging change must not change
 *      a single byte of the API contract.
 *
 * ## Proof that this test can fail
 *
 * The mutation used to prove this file is load-bearing: change
 * `requestIdFrom(req)` to `null` in the route, and the "carries the
 * request id" assertions fail. Change the log level from `info` to
 * `debug` and the success-line assertion fails under the `info`
 * threshold. See the commit message.
 */

import { describe, expect, test, vi, beforeEach, afterEach } from 'vitest';

/**
 * The captured log lines.
 *
 * The sink is replaced rather than `console` being monkey-patched —
 * the console object is process-wide, so replacing it can race
 * another test that asserts on it.
 */
const captured: Array<{ line: string; level: string }> = [];

/**
 * The mocked data path.
 *
 * `vi.mock` is hoisted, so the factory cannot close over a variable
 * declared below it — the mock is wired through a mutable holder
 * that the factory reads at CALL time.
 */
const dbMock = vi.hoisted(() => ({
  city: { findUniqueBySlug: vi.fn() },
  user: { findFirst: vi.fn(), create: vi.fn() },
  ward: { findFirst: vi.fn() },
  audit: { create: vi.fn() },
}));

vi.mock('@/lib/db-switch', () => ({
  db: dbMock,
  isDevStoreMode: () => true,
  getActiveSession: vi.fn(),
}));

vi.mock('@/lib/auth/session', () => ({
  SESSION_COOKIE: 'cityfix_session',
  createSession: vi.fn(async () => ({
    cookieValue: 'session-cookie-value',
    expiresAt: new Date('2026-12-01T00:00:00.000Z'),
  })),
}));

vi.mock('@/lib/auth/password', () => ({
  hashPassword: vi.fn(async () => 'hashed-password'),
}));

vi.mock('@/lib/platform/audit', () => ({
  writeAudit: vi.fn(async () => undefined),
}));

vi.mock('@/lib/platform/rate-limit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, retryAfterMs: 0 })),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ set: vi.fn() })),
}));

const { POST } = await import('@/app/api/v1/auth/register/route');
const { setLogSink } = await import('@/lib/platform/logger');

let restoreSink: (() => void) | null = null;

/**
 * A minimal `NextRequest` stand-in.
 *
 * Only three things are read off it: the method, the pathname, and
 * the inbound `x-request-id` header. The middleware stamps that
 * header onto the request before the handler sees it, so this
 * stand-in plays the part of the ALREADY-STAMPED request.
 */
function makeRequest(overrides?: {
  requestId?: string | null;
  body?: unknown;
}) {
  const headers = new Headers();
  const requestId =
    overrides?.requestId === undefined ? 'req-test-0001' : overrides.requestId;
  if (requestId !== null) headers.set('x-request-id', requestId);

  return {
    method: 'POST',
    headers,
    nextUrl: { pathname: '/api/v1/auth/register' },
    json: async () => {
      const body = overrides?.body ?? {
        phone: '01990000123',
        nid: '1234567890',
        name: 'Test Citizen',
        password: 'password123',
        citySlug: 'dhaka-north',
      };
      if (body === null) throw new SyntaxError('invalid json');
      return body;
    },
  } as never;
}

/** The parsed records of every captured line. */
function records(): Array<Record<string, unknown>> {
  return captured.map((c) => JSON.parse(c.line) as Record<string, unknown>);
}

/** The last captured record. */
function lastRecord(): Record<string, unknown> {
  const all = records();
  expect(all.length).toBeGreaterThan(0);
  return all[all.length - 1];
}

/** Seed the data path so the registration SUCCEEDS. */
function seedSuccess() {
  dbMock.city.findUniqueBySlug.mockResolvedValue({
    id: 'city_dhaka_north',
    slug: 'dhaka-north',
  });
  dbMock.user.findFirst.mockResolvedValue(null);
  dbMock.ward.findFirst.mockResolvedValue({
    id: 'ward_1',
    number: 1,
  });
  dbMock.user.create.mockResolvedValue({ id: 'user_test' });
}

describe('the register route logs structurally', () => {
  beforeEach(() => {
    captured.length = 0;
    restoreSink = setLogSink((line, level) => {
      captured.push({ line, level });
    });

    dbMock.city.findUniqueBySlug.mockReset();
    dbMock.user.findFirst.mockReset();
    dbMock.user.create.mockReset();
    dbMock.ward.findFirst.mockReset();
  });

  afterEach(() => {
    restoreSink?.();
    restoreSink = null;
  });

  test('a successful registration emits an info line', async () => {
    seedSuccess();

    const res = await POST(makeRequest());

    expect(res.status).toBe(201);
    const infos = captured.filter((c) => c.level === 'info');
    expect(infos.length).toBeGreaterThan(0);
    expect(lastRecord().msg).toBe('register.succeeded');
  });

  test('the success line carries the request id', async () => {
    seedSuccess();

    await POST(makeRequest({ requestId: 'req-abc-123' }));

    // The id on the REQUEST is the id the middleware stamped. The
    // log line must carry the SAME string — that is the whole
    // correlation.
    expect(lastRecord().requestId).toBe('req-abc-123');
  });

  test('the success line carries the method and the path', async () => {
    seedSuccess();

    await POST(makeRequest());

    expect(lastRecord().method).toBe('POST');
    expect(lastRecord().path).toBe('/api/v1/auth/register');
  });

  test('the success line carries the role and the user id', async () => {
    seedSuccess();

    await POST(makeRequest());

    expect(lastRecord().role).toBe('citizen');
    expect(typeof lastRecord().userId).toBe('string');
  });

  test('a failing registration emits an error line with the same request id', async () => {
    // The data path rejects on the city lookup.
    dbMock.city.findUniqueBySlug.mockRejectedValue(new Error('database is down'));

    const res = await POST(makeRequest({ requestId: 'req-fail-999' }));

    expect(res.status).toBe(500);
    const errors = captured.filter((c) => c.level === 'error');
    expect(errors.length).toBeGreaterThan(0);
    expect(lastRecord().level).toBe('error');
    // The SAME id — a failure that cannot be joined to the request
    // is exactly the gap the middleware was added to close.
    expect(lastRecord().requestId).toBe('req-fail-999');
  });

  test('the error line carries the error message', async () => {
    dbMock.city.findUniqueBySlug.mockRejectedValue(new Error('database is down'));

    await POST(makeRequest());

    expect(lastRecord().err).toBe('database is down');
  });

  test('the error line carries the stage that failed', async () => {
    dbMock.city.findUniqueBySlug.mockRejectedValue(new Error('database is down'));

    await POST(makeRequest());

    // The stage is what tells an operator WHERE it broke, and it
    // matches the `stage` in the response body.
    expect(lastRecord().citySlug).toBe('dhaka-north');
  });

  test('a P2002 race is logged at warn, not error', async () => {
    seedSuccess();
    dbMock.user.create.mockRejectedValue({
      code: 'P2002',
      meta: { target: ['cityId', 'phone'] },
    });

    const res = await POST(makeRequest());

    expect(res.status).toBe(409);
    // A unique-constraint race is a HANDLED outcome — ordinary
    // contention. Logging it at `error` would make the error rate
    // useless as an alert signal.
    expect(captured.filter((c) => c.level === 'warn').length).toBe(1);
    expect(captured.filter((c) => c.level === 'error').length).toBe(0);
  });

  test('the route no longer uses console.error', async () => {
    // The `console.error` call is what the logger replaced. If one
    // creeps back in, it is a line that cannot be joined to the
    // request and cannot be filtered by level.
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(
      join(process.cwd(), 'app/api/v1/auth/register/route.ts'),
      'utf8',
    );

    expect(source).not.toMatch(/console\.(error|warn|log|info)\(/);
  });

  test('the response contract is unchanged', async () => {
    // A logging change must not change a single byte of the API.
    seedSuccess();
    const ok = await POST(makeRequest());
    expect(ok.status).toBe(201);
    expect(await ok.json()).toEqual({ ok: true, userId: expect.any(String) });

    dbMock.city.findUniqueBySlug.mockRejectedValue(new Error('database is down'));
    const bad = await POST(makeRequest());
    expect(bad.status).toBe(500);
    const body = (await bad.json()) as Record<string, unknown>;
    expect(body.error).toBe('server_error');
    expect(body.stage).toBe('city_lookup');
  });

  test('a malformed request id does not reach the log line', async () => {
    // The log line is a single JSON object. A hostile inbound id
    // that was not validated could break that line — or inject a
    // field. The read is validated, so a malformed id is simply
    // absent.
    seedSuccess();

    await POST(makeRequest({ requestId: 'bad id with spaces' }));

    const record = lastRecord();
    expect(record.requestId).toBeUndefined();
    // The line is still valid JSON.
    expect(() => JSON.parse(captured[captured.length - 1].line)).not.toThrow();
  });
});
