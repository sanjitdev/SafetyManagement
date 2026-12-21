/**
 * Request context — read the current request's id from a handler.
 * (lib/platform/request-context.ts)
 *
 * WHY THIS IS A SEPARATE FILE
 * ---------------------------
 * `lib/platform/request-id.ts` is imported by `middleware.ts`, which
 * runs in the **Edge runtime**. `next/headers` is a NODE-only
 * module — importing it into the Edge bundle fails the build:
 *
 *     Module build failed: ... "next/headers" ...
 *
 * So the handler-side accessor lives here, in its own module, and is
 * imported only by route handlers (which run in the Node runtime).
 * The split keeps the Edge bundle free of Node-only imports.
 *
 * WHAT IT DOES
 * ------------
 * The middleware stamps the request id onto the request headers, so a
 * handler reads it back with `headers().get('x-request-id')`. This
 * module wraps that read and returns `null` when there is no id —
 * which happens when the middleware was bypassed (a route invoked
 * directly in a unit test, or a request that never went through the
 * middleware chain).
 *
 * Returning `null` rather than minting a NEW id is deliberate: a
 * handler-minted id would be a DIFFERENT id from the one on the
 * response header, and the whole point is that they are the same
 * value. If there is no id on the request, there is no id to log.
 */

import { headers } from 'next/headers';
import {
  REQUEST_ID_HEADER,
  sanitiseInboundId,
} from '@/lib/platform/request-id';

/**
 * The current request's id, or `null` when there is none.
 *
 * The read is wrapped because `headers()` throws when called
 * outside a request scope — and a logger must never be the thing
 * that breaks a handler.
 */
export async function getRequestId(): Promise<string | null> {
  try {
    const store = await headers();
    return sanitiseInboundId(store.get(REQUEST_ID_HEADER));
  } catch {
    return null;
  }
}

/**
 * The request id carried by a request the handler already holds.
 *
 * A route handler receives a `NextRequest`. The middleware stamped the
 * id onto that request's headers, so the handler can read it
 * DIRECTLY — no `next/headers` round trip, and no `await` in the
 * logging path.
 *
 * `await headers()` would also work, but it is asynchronous, and a
 * synchronous read keeps the logger's call sites free of `await` in
 * a catch block — which matters, because a catch block that has to
 * `await` before it can log is a catch block that can log the wrong
 * thing.
 *
 * The value is validated with the same `sanitiseInboundId` as every
 * other read, so a hostile inbound id cannot inject anything into a
 * log line.
 */
export function requestIdFrom(request: {
  headers: { get(name: string): string | null };
}): string | null {
  try {
    return sanitiseInboundId(request.headers.get(REQUEST_ID_HEADER));
  } catch {
    return null;
  }
}

/**
 * Extract the caller IP address from standard proxy headers (`x-forwarded-for`,
 * falling back to `x-real-ip` or `'unknown'`).
 */
export function clientIpFrom(request: {
  headers: { get(name: string): string | null };
}): string {
  const fwd = request.headers.get('x-forwarded-for');
  return fwd?.split(',')[0]?.trim() ?? request.headers.get('x-real-ip') ?? 'unknown';
}
