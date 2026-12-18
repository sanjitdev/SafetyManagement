/**
 * Root middleware — request id / correlation id.
 *
 * WHAT IT DOES
 * ------------
 * One thing, on every request:
 *
 *   1. Resolve a request id — the inbound `x-request-id` if the
 *      caller sent a valid one, otherwise a freshly minted one.
 *   2. Stamp it onto the request, so any handler can read it via
 *      `getRequestId()`.
 *   3. Echo it on the response, so the caller (or the platform's
 *      edge log) can quote it.
 *
 * WHY
 * ---
 * See `lib/platform/request-id.ts` for the long form. The short
 * version: the codebase had no request identifiers at all, so a
 * failure in a log line could not be joined to the request that
 * caused it. The id is the cheapest possible fix.
 *
 * WHY THIS IS IN THE MIDDLEWARE AND NOT IN EACH HANDLER
 * -----------------------------------------------------
 * Because the id has to be present on the request BEFORE the handler
 * runs — a handler that reads it must not have to be the thing that
 * created it, or every handler would need its own minting logic and
 * the ids would drift. Middleware is the one place every request
 * passes through exactly once.
 *
 * SCOPE — WHAT IT DELIBERATELY DOES NOT DO
 * ----------------------------------------
 * This middleware is ADDITIVE ONLY:
 *
 *   - It does not authenticate, redirect, rewrite, or block. Every
 *     request that succeeded before still succeeds, and every request
 *     that 403'd before still 403's. Auth stays in the handlers
 *     (and in `getActiveSession`), where the scope rules live.
 *   - It does not inspect the body.
 *   - It does not set cookies.
 *   - It does not touch the response status or body.
 *
 * The only observable change is that a response now carries an
 * `x-request-id` header it did not carry before. That is the whole
 * contract.
 *
 * THE ONE PLACE IT MUST NOT BREAK THINGS
 * ---------------------------------------
 * A middleware that throws turns every request into a 500. So the
 * id resolution is wrapped: if anything in it goes wrong, the
 * request proceeds with NO id rather than failing. A missing
 * correlation id is a smaller problem than a dead site.
 */

import { NextResponse, type NextRequest } from 'next/server';
import {
  REQUEST_ID_HEADER,
  resolveRequestId,
} from '@/lib/platform/request-id';

/**
 * The request header the id is carried on.
 *
 * `x-request-id` is the de-facto convention (it is what Vercel,
 * Datadog, Fastly and most API gateways use), and an inbound id in
 * that header is what a retrying client will echo back.
 */
export const REQUEST_ID_REQUEST_HEADER = REQUEST_ID_HEADER;

/**
 * Resolve the id for a request, tolerating any failure.
 *
 * The `try/catch` is the point of this helper: a middleware throw is
 * a 500 on EVERY route, including the public ones. A broken id
 * resolver must degrade to "no id", never to "no site".
 */
function safeResolveRequestId(request: NextRequest): string | null {
  try {
    return resolveRequestId(request.headers.get(REQUEST_ID_HEADER));
  } catch {
    return null;
  }
}

export function middleware(request: NextRequest) {
  const requestId = safeResolveRequestId(request);

  // ── Stamp the request so downstream handlers can read the id ──
  //
  // The header MUST be passed to `NextResponse.next({ request })`,
  // NOT assigned to `request.headers`. `NextRequest.headers` is a
  // GETTER-ONLY property — the prototype descriptor has no setter,
  // so `request.headers = headers` throws
  // "Cannot set property headers of #<_Request> which has only a
  // getter". A throw here is a 500 on EVERY route.
  //
  // (This was caught by the unit test that drives a REAL
  // `NextRequest` rather than a stand-in; the stand-in had a
  // writable `headers` property and hid the defect.)
  //
  // `NextResponse.next({ request: { headers } })` is the documented
  // Next.js way to forward modified request headers downstream. The
  // handler then reads it with `headers().get('x-request-id')`.
  let response: NextResponse;

  if (requestId) {
    try {
      const headers = new Headers(request.headers);
      headers.set(REQUEST_ID_HEADER, requestId);
      response = NextResponse.next({ request: { headers } });
    } catch {
      // Fall through to the plain response below. The id will still
      // be echoed on the response, so the caller can still quote it;
      // only the in-request copy is missing.
      response = NextResponse.next();
    }
  } else {
    response = NextResponse.next();
  }

  // ── Echo it on the response ────────────────────────────────────
  //
  // `NextResponse.next()` produces a response whose headers are
  // writable — unlike the request headers. Setting the header here
  // is what puts the id in front of the caller and in front of the
  // platform's edge log, which is where a citizen-support engineer
  // starts when a user quotes a failing request.
  if (requestId) {
    response.headers.set(REQUEST_ID_HEADER, requestId);
  }

  return response;
}

export const config = {
  /**
   * Match every path EXCEPT Next.js internals and the static assets.
   *
   * The exclusions are not about the id — they are about not
   * PAYING for the id on requests where it could never be read:
   *
   *   - `_next/*`  — the build output. Static files; a per-request
   *     id on a chunk download is pure overhead.
   *   - favicon / robots / sitemap — same reasoning.
   *
   * Everything else, INCLUDING `/api/*`, is matched: the API is
   * where the errors are.
   *
   * NOTE: the matcher is deliberately NOT restricted to `/api`. A
   * page render fans out into many API calls, and the id that ties
   * the page load to those calls is exactly the one a support
   * engineer needs.
   */
  matcher: ['/((?!_next/static|_next/image|favicon.ico|robots.txt|sitemap.xml).*)'],
};
