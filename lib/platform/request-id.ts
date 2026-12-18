/**
 * Request id / correlation id (lib/platform/request-id.ts).
 *
 * WHY THIS EXISTS
 * ---------------
 * The codebase had ZERO request identifiers. `grep -rniE
 * "request-?id|correlation|traceparent"` across `app/` and `lib/`
 * returned nothing, and every error path logged a bare message:
 *
 *     console.error('[register] user.create failed', { userId, err });
 *
 * That log line cannot be joined to anything. When a citizen reports
 * "it failed" and the platform logs 10,000 registrations, there is no
 * way to find the one request that broke — no id in the log, no id in
 * the response, no id the citizen could quote. The same request also
 * fans out: a single `/api/v1/crew/tickets/[id]/photos` POST touches
 * several rows, and a page load fans out into a dozen API calls that
 * the frontend never correlates.
 *
 * A request id is the cheapest possible fix: ONE value, stamped on
 * the request, echoed on the response, and carried into every log
 * line and error payload that request produces. It turns "something
 * failed" into "request 7f3a… failed, here is the log line".
 *
 * DESIGN NOTES
 * ------------
 * - **Honour an inbound id.** If a client (or an upstream proxy, or
 *   a retry) already sent `x-request-id`, that value is ADOPTED, not
 *   replaced. Otherwise a retry of a failed call would land with a
 *   different id and the two halves of one incident could not be
 *   joined. But the inbound value is VALIDATED first — see
 *   `sanitiseInboundId`.
 * - **The id is opaque, not a secret.** It carries no user data, no
 *   city, no role. It is safe to hand to a citizen.
 * - **Validation is a security boundary, not tidiness.** The id is
 *   echoed into a response header. An unvalidated inbound value
 *   would let a caller inject CR/LF (header splitting) or an
 *   arbitrarily long string (a slowloris-style amplification into
 *   every log line). So the inbound value is constrained to a
 *   conservative charset and a hard length.
 * - **No `node:` builtin import, and no `require`.**
 *   This module is imported by `middleware.ts`, which runs in the
 *   Edge runtime. Two shapes both fail there:
 *
 *     require('node:crypto')   → UnhandledSchemeError: Reading from
 *                                "node:crypto" is not handled by
 *                                plugins. (A `require` inside a
 *                                function body is invisible to
 *                                Next.js's polyfill substitution.)
 *
 *     import … from 'node:crypto' → the same UnhandledSchemeError.
 *                                Next.js 14.2's Edge webpack config
 *                                does not polyfill the `node:`
 *                                prefix — only the BARE `crypto`
 *                                specifier is aliased to the
 *                                WebCrypto-backed shim.
 *
 *   So this module uses the WebCrypto API directly
 *   (`globalThis.crypto`) and imports NOTHING. That is the only
 *   shape that is correct in the Edge runtime, in Node 20, and in a
 *   plain unit-test process.
 *
 *   This was caught by hitting the RUNNING app, not by the unit
 *   test: the unit test runs in Node, where `require('node:crypto')`
 *   works perfectly and the Edge build never happens.
 */

/**
 * The header the id is read from and written to.
 *
 * Lower-case on purpose: HTTP header names are case-insensitive, but
 * `Headers.get()` normalises to lower-case, so a single constant
 * avoids the classic "I set `X-Request-Id` and read `x-request-id`"
 * bug.
 */
export const REQUEST_ID_HEADER = 'x-request-id';

/**
 * The maximum length of an inbound id we will adopt.
 *
 * 128 chars is far more than any legitimate id (a UUID is 36) and
 * short enough that a hostile caller cannot push megabytes into every
 * log line and every response header.
 */
export const MAX_REQUEST_ID_LENGTH = 128;

/**
 * The charset a request id may contain.
 *
 * Word characters, a dash and a dot. That covers UUIDs, ULIDs,
 * base36 ticket codes, and the `req_<random>` form this module
 * generates — and nothing that could break a header or a log line.
 *
 * Note the absence of `$` and `&`: both are legal in a header value,
 * but `$` is a special character in some log-viewer regular
 * expressions and `&` would be ambiguous in a query string that
 * someone later re-parses.
 */
const VALID_ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;

/**
 * Validate and normalise an INBOUND request id.
 *
 * Returns `null` when the inbound value is unusable, which tells the
 * caller to mint a fresh one. Reusing a malformed inbound value
 * would defeat the purpose of the header: two different requests
 * could end up with the same "id", and the incident could not be
 * disambiguated.
 *
 * The value is trimmed before validation — a header value with
 * surrounding whitespace is a transport artefact, not a meaningful
 * part of the id, and `Headers.get()` does not strip it.
 */
export function sanitiseInboundId(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_REQUEST_ID_LENGTH) return null;
  if (!VALID_ID_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/**
 * Mint a fresh request id.
 *
 * Uses ONLY the WebCrypto API — no `node:` import, no `require`.
 * See the module docblock for why: this module is bundled for the
 * Edge runtime, where `node:crypto` is not resolvable.
 *
 * `crypto.randomUUID()` is the primary path (WebCrypto has had it
 * since 2022; Node 19+, the Edge runtime, and every modern browser
 * all have it). The `getRandomValues` fallback covers the older
 * runtimes, and produces the same 32 hex chars.
 *
 * The id is not a secret, but it must not be GUESSABLE — a guessable
 * id would let a caller guess another request's id and read that
 * request's logs. Both paths are cryptographically random.
 */
export function mintRequestId(): string {
  const cryptoRef = globalThis.crypto;

  if (cryptoRef && typeof cryptoRef.randomUUID === 'function') {
    return cryptoRef.randomUUID();
  }

  if (cryptoRef && typeof cryptoRef.getRandomValues === 'function') {
    const bytes = cryptoRef.getRandomValues(new Uint8Array(16));
    let hex = '';
    for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
    return hex;
  }

  // A runtime with neither WebCrypto method. This cannot happen in
  // Node 20 or in the Edge runtime, so it is a last-resort guard
  // rather than a supported path — but it must still return
  // something VALID, because the result is written into a response
  // header and a log line.
  //
  // `Date.now()` + `Math.random()` is not cryptographically strong,
  // which is why it is the LAST resort and not the first.
  return `req_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`;
}

/**
 * Resolve the id for one request.
 *
 * Prefers a valid inbound id (so a retry or an upstream proxy keeps
 * the correlation) and mints a new one otherwise. The result is
 * ALWAYS a valid id — this function never returns a value that
 * would fail `sanitiseInboundId`.
 */
export function resolveRequestId(inbound: string | null | undefined): string {
  return sanitiseInboundId(inbound) ?? mintRequestId();
}
