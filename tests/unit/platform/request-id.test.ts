/**
 * Vitest: the request-id module and the root middleware.
 *
 * ## Why this test exists
 *
 * The request id is a CORRELATION value — its whole job is to be
 * the same string in three places (the request header, the response
 * header, and the log line) so that a failure can be traced back to
 * the request that caused it. That property is easy to break
 * silently:
 *
 *   - If the middleware echoes a DIFFERENT id than it stamps, a
 *     support engineer following the id in the response header finds
 *     nothing in the logs.
 *   - If an inbound id is trusted without validation, a caller can
 *     inject CRLF into the response header (header splitting) or
 *     push a megabyte into every log line.
 *   - If the middleware THROWS, every route becomes a 500 — the
 *     correlation feature would take down the site it is meant to
 *     diagnose.
 *
 * So all three are pinned here.
 *
 * ## Proof that this test can fail
 *
 * The mutation used to prove this file is load-bearing: make the
 * middleware mint a NEW id for the response instead of echoing the
 * stamped one. The "the response echoes the id the request carried"
 * test then fails. See the commit message.
 */

import { describe, expect, test, vi } from 'vitest';
import {
  MAX_REQUEST_ID_LENGTH,
  REQUEST_ID_HEADER,
  mintRequestId,
  resolveRequestId,
  sanitiseInboundId,
} from '@/lib/platform/request-id';

/**
 * A minimal `NextRequest` stand-in.
 *
 * The real `NextRequest` is a Next.js class with a read-only
 * `headers` getter, which is exactly the constraint the middleware
 * has to work around (it clones the headers rather than mutating
 * them). This stand-in reproduces the writable-headers behaviour so
 * the test exercises the real code path.
 */
function makeRequest(inbound?: string | null) {
  const headers = new Headers();
  if (inbound !== undefined && inbound !== null) {
    headers.set(REQUEST_ID_HEADER, inbound);
  }
  return {
    headers,
    nextUrl: { pathname: '/api/v1/tickets' },
  } as never;
}

/**
 * The id the middleware FORWARDED to the downstream handler.
 *
 * `NextResponse.next({ request: { headers } })` records the
 * forwarded header set on the response under Next.js's own
 * `x-middleware-*` keys. Reading it back is the only way to observe
 * what the route handler will actually see — `request.headers` is
 * getter-only on a real `NextRequest`, so the middleware cannot
 * (and must not) mutate it in place.
 */
function forwardedId(response: { headers: Headers }): string | null {
  const overridden = response.headers.get('x-middleware-override-headers');
  if (!overridden || !overridden.includes(REQUEST_ID_HEADER)) return null;
  return response.headers.get(`x-middleware-request-${REQUEST_ID_HEADER}`);
}

describe('sanitiseInboundId', () => {
  test('accepts a plain UUID', () => {
    expect(
      sanitiseInboundId('7f3a9c2e-1b4d-4e6f-8a9b-0c1d2e3f4a5b'),
    ).toBe('7f3a9c2e-1b4d-4e6f-8a9b-0c1d2e3f4a5b');
  });

  test('accepts ULIDs, base36 codes and the req_ form', () => {
    expect(sanitiseInboundId('01H8XYZ0000000000000000')).toBe(
      '01H8XYZ0000000000000000',
    );
    expect(sanitiseInboundId('TIX-0K9A')).toBe('TIX-0K9A');
    expect(sanitiseInboundId('req_abc123.def-456')).toBe('req_abc123.def-456');
  });

  test('trims surrounding whitespace before validating', () => {
    // A header value with stray whitespace is a transport artefact.
    // `Headers.get()` does not strip it, so the middleware would
    // otherwise reject an id that is perfectly good.
    expect(sanitiseInboundId('  abc-123  ')).toBe('abc-123');
  });

  test('rejects a value containing CR or LF', () => {
    // Header splitting: a value with CRLF could terminate the
    // header and inject a second one.
    expect(sanitiseInboundId('abc\r\nX-Injected: yes')).toBeNull();
    expect(sanitiseInboundId('abc\nX-Injected: yes')).toBeNull();
  });

  test('rejects a value with characters outside the allowed charset', () => {
    expect(sanitiseInboundId('abc def')).toBeNull();
    expect(sanitiseInboundId('abc<script>')).toBeNull();
    expect(sanitiseInboundId('abc$d')).toBeNull();
    expect(sanitiseInboundId('abc&d')).toBeNull();
  });

  test('rejects an over-long value', () => {
    const tooLong = 'a'.repeat(MAX_REQUEST_ID_LENGTH + 1);
    expect(sanitiseInboundId(tooLong)).toBeNull();
  });

  test('rejects an empty or absent value', () => {
    expect(sanitiseInboundId('')).toBeNull();
    expect(sanitiseInboundId('   ')).toBeNull();
    expect(sanitiseInboundId(null)).toBeNull();
    expect(sanitiseInboundId(undefined)).toBeNull();
  });
});

describe('mintRequestId', () => {
  test('mints a value that passes its own validation', () => {
    const id = mintRequestId();
    expect(sanitiseInboundId(id)).toBe(id);
  });

  test('mints a different value every time', () => {
    // The id must not be guessable — a guessable id would let a
    // caller guess another request's id and read that request's
    // logs.
    const ids = new Set(Array.from({ length: 50 }, () => mintRequestId()));
    expect(ids.size).toBe(50);
  });
});

describe('resolveRequestId', () => {
  test('adopts a valid inbound id', () => {
    // A retrying client — or an upstream proxy — sends the SAME id
    // on the retry. Adopting it keeps the two halves of one
    // incident joinable.
    expect(resolveRequestId('abc-123')).toBe('abc-123');
  });

  test('mints a fresh id for a missing inbound id', () => {
    const id = resolveRequestId(null);
    expect(sanitiseInboundId(id)).toBe(id);
  });

  test('mints a fresh id for a MALFORMED inbound id', () => {
    // Two different requests could otherwise end up sharing a
    // "same" malformed id, and the incident could not be
    // disambiguated.
    const id = resolveRequestId('bad id with spaces');
    expect(id).not.toBe('bad id with spaces');
    expect(sanitiseInboundId(id)).toBe(id);
  });
});

describe('getRequestId (lib/platform/request-context.ts)', () => {
  test('returns null when the request carries no id', async () => {
    // `next/headers` is not available in a bare unit-test process,
    // so the helper must degrade to null rather than throw. A
    // logger that broke a handler would be worse than no logger.
    const { getRequestId } = await import('@/lib/platform/request-context');
    await expect(getRequestId()).resolves.toBeNull();
  });

  test('reads the id the middleware stamped on the request', async () => {
    // `next/headers` is mocked so the read is controllable — the
    // handler-side accessor must return EXACTLY the id the
    // middleware put on the request, not a freshly minted one.
    //
    // `vi.resetModules()` is required: the module was already
    // imported by the previous test, so the mock would otherwise be
    // registered too late to take effect.
    vi.resetModules();
    vi.doMock('next/headers', () => ({
      headers: async () => ({
        get: (name: string) =>
          name.toLowerCase() === REQUEST_ID_HEADER ? 'stamped-id' : null,
      }),
    }));

    const { getRequestId } = await import('@/lib/platform/request-context');
    await expect(getRequestId()).resolves.toBe('stamped-id');

    vi.doUnmock('next/headers');
    vi.resetModules();
  });

  test('returns null for a MALFORMED id on the request', async () => {
    // A malformed id must not reach a log line — the same
    // validation the middleware applies applies here.
    vi.resetModules();
    vi.doMock('next/headers', () => ({
      headers: async () => ({
        get: (name: string) =>
          name.toLowerCase() === REQUEST_ID_HEADER ? 'bad id' : null,
      }),
    }));

    const { getRequestId } = await import('@/lib/platform/request-context');
    await expect(getRequestId()).resolves.toBeNull();

    vi.doUnmock('next/headers');
    vi.resetModules();
  });
});

describe('the root middleware', () => {
  test('stamps an id on the request and echoes it on the response', async () => {
    const { middleware } = await import('@/middleware');

    const request = makeRequest();
    const response = middleware(request);

    const stamped = forwardedId(response);
    const echoed = response.headers.get(REQUEST_ID_HEADER);

    expect(stamped).toBeTruthy();
    // The two MUST be the same string. If they differ, the id in
    // the response header cannot be found in the logs.
    expect(echoed).toBe(stamped);
  });

  test('adopts a valid inbound id on both sides', async () => {
    const { middleware } = await import('@/middleware');

    const request = makeRequest('client-supplied-id');
    const response = middleware(request);

    expect(forwardedId(response)).toBe('client-supplied-id');
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe('client-supplied-id');
  });

  test('replaces a MALFORMED inbound id with a fresh one', async () => {
    const { middleware } = await import('@/middleware');

    const request = makeRequest('bad id');
    const response = middleware(request);

    const echoed = response.headers.get(REQUEST_ID_HEADER);
    expect(echoed).not.toBe('bad id');
    expect(sanitiseInboundId(echoed)).toBe(echoed);
  });

  test('the response header cannot be split by a crafted inbound id', async () => {
    const { middleware } = await import('@/middleware');

    // The WHATWG `Headers` class REJECTS a CRLF value at `set()`
    // time, so a CRLF id cannot even be constructed through the
    // normal API — the guard is a defence in depth. But a
    // CRLF-bearing value CAN arrive from a proxy that is not
    // speaking WHATWG headers, so the middleware must still
    // refuse it.
    //
    // The stand-in below therefore reads the inbound value from a
    // plain property, bypassing the `Headers` validation, and
    // presents it to the middleware exactly as a hostile proxy
    // would.
    const request = {
      headers: {
        get: (name: string) =>
          name.toLowerCase() === REQUEST_ID_HEADER
            ? 'abc\r\nX-Injected: yes'
            : null,
      },
      nextUrl: { pathname: '/api/v1/tickets' },
    } as never;

    const response = middleware(request);

    // The injected header must not exist as a separate header.
    expect(response.headers.get('x-injected')).toBeNull();
    expect(response.headers.get(REQUEST_ID_HEADER)).not.toContain('\r');
    expect(response.headers.get(REQUEST_ID_HEADER)).not.toContain('\n');
  });

  test('never throws when the id cannot be resolved', async () => {
    // A middleware throw is a 500 on EVERY route. The feature must
    // degrade to "no id", never to "no site".
    const { middleware } = await import('@/middleware');

    const request = {
      get headers(): Headers {
        throw new Error('headers are unavailable');
      },
    } as never;

    // The middleware must not propagate the failure.
    expect(() => middleware(request)).not.toThrow();
  });

  test('does not change the response status or body', async () => {
    const { middleware } = await import('@/middleware');

    const request = makeRequest();
    const response = middleware(request);

    // The middleware is ADDITIVE ONLY: it must not turn a 200 into
    // a 3xx, and it must not consume the body.
    expect(response.status).toBe(200);
    expect(response.body).toBeNull();
  });

  test('does not mutate the caller-supplied header map in place', async () => {
    const { middleware } = await import('@/middleware');

    const original = new Headers({ 'x-other': 'keep-me' });
    const request = { headers: original } as never;

    middleware(request);

    // The middleware clones the headers rather than mutating them,
    // so the caller's map is untouched.
    expect(original.get(REQUEST_ID_HEADER)).toBeNull();
    expect(original.get('x-other')).toBe('keep-me');
  });

  test('preserves every other inbound header', async () => {
    const { middleware } = await import('@/middleware');

    const request = makeRequest();
    (request as unknown as { headers: Headers }).headers.set(
      'x-tenant',
      'dhaka-north',
    );
    (request as unknown as { headers: Headers }).headers.set(
      'content-type',
      'application/json',
    );

    const response = middleware(request);

    // A middleware that dropped or clobbered an inbound header would
    // break the request it is meant to observe. The forwarded set
    // must be a SUPERSET of what came in, plus the request id.
    const overridden = response.headers.get('x-middleware-override-headers') ?? '';
    expect(overridden).toContain(REQUEST_ID_HEADER);
    expect(overridden).toContain('x-tenant');
    expect(overridden).toContain('content-type');
  });

  test('works against a REAL NextRequest', async () => {
    // The stand-in above has a writable `headers` property. The real
    // `NextRequest` does NOT — `headers` is getter-only, so
    // assigning to it throws. This test drives the real class so
    // that defect cannot hide.
    const { NextRequest } = await import('next/server');
    const { middleware } = await import('@/middleware');

    const request = new NextRequest('https://cityfix.test/api/v1/tickets', {
      headers: { 'x-request-id': 'real-next-request-id' },
    });

    const response = middleware(request);

    // The middleware must NOT throw on a real NextRequest.
    expect(response.status).toBe(200);
    expect(response.headers.get(REQUEST_ID_HEADER)).toBe('real-next-request-id');
  });

  test('forwards the stamped id to the downstream handler', async () => {
    // The id has to reach the route handler on the REQUEST, not just
    // on the response. `NextResponse.next({ request: { headers } })`
    // is the only supported way to do that — `request.headers` is
    // getter-only, so assigning to it throws.
    const { NextRequest } = await import('next/server');
    const { middleware } = await import('@/middleware');

    const request = new NextRequest('https://cityfix.test/api/health');
    const response = middleware(request);

    // `response.headers.get('x-middleware-override-headers')` is how
    // Next.js records that the middleware forwarded request headers.
    // The forwarded set is exposed on the response under the
    // `x-middleware-request-*` keys.
    const overridden = response.headers.get('x-middleware-override-headers');
    expect(overridden).toContain(REQUEST_ID_HEADER);

    // The forwarded id must be the SAME id the response echoes.
    const forwarded = response.headers.get('x-middleware-request-x-request-id');
    const echoed = response.headers.get(REQUEST_ID_HEADER);
    expect(forwarded).toBe(echoed);
    expect(sanitiseInboundId(forwarded as string)).toBe(forwarded);
  });

  test('does not throw when the middleware forwards request headers', async () => {
    // The regression this pins: assigning `request.headers = ...` on
    // a real `NextRequest` throws "Cannot set property headers of
    // #<_Request> which has only a getter", which in the middleware
    // runtime is a 500 on every route.
    const { NextRequest } = await import('next/server');
    const { middleware } = await import('@/middleware');

    const request = new NextRequest('https://cityfix.test/api/health');

    expect(() => middleware(request)).not.toThrow();
  });
});
