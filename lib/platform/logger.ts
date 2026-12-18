/**
 * Structured logger (lib/platform/logger.ts).
 *
 * WHY THIS EXISTS
 * ---------------
 * The codebase had no logger abstraction. Every failure path reached
 * for `console.error` with a hand-rolled message and a hand-rolled
 * context object:
 *
 *     console.error('[register] user.create failed', {
 *       userId, cityId, err: (e as Error).message, stack: (e as Error).stack,
 *     });
 *
 * That form has three problems, and each one costs something real
 * when a citizen says "it failed":
 *
 *   1. **The output is not machine-readable.** `console.error` with
 *      two arguments prints a human sentence. A log aggregator has to
 *      guess where the message ends and the fields begin, so the
 *      fields are not queryable — you cannot ask "show me every
 *      `user.create` failure for city X" without a regex over free
 *      text.
 *   2. **There is no request context.** The log line says
 *      `[register]` — a route name somebody typed. It does not say
 *      WHICH request failed, so two concurrent registrations produce
 *      two identical lines with nothing to tell them apart.
 *   3. **There are no levels.** `console.error` is used for a P2002
 *      race (which is a normal, HANDLED outcome, and is even
 *      logged with `console.warn` on the neighbouring branch) and
 *      for a database being down. Nothing distinguishes "expected
 *      contention" from "the database is unreachable", so an alert
 *      on error-rate cannot be built.
 *
 * The request-id middleware (lib/platform/request-id.ts) already
 * solves (2) at the transport level. This module is the other half:
 * it puts that id — plus the role and the path — into the log LINE,
 * so a log line can be joined to a request and a request to a
 * response.
 *
 * THE SHAPE
 * ---------
 * One JSON object per line:
 *
 *     {"ts":"2026-11-06T09:44:00.000Z","level":"error","msg":"user.create failed",
 *      "requestId":"7f3a9c2e-…","role":"citizen","method":"POST","path":"/api/v1/auth/register",
 *      "userId":"user_1a2b3c","err":"connection refused","stack":"…"}
 *
 * JSON-lines is the format that survives everything: `grep` still
 * finds it, `jq` can parse it, a log shipper can index it, and a
 * terminal can still read it without a decoder.
 *
 * WHY A TIMESTAMP FROM THE PINNED CLOCK
 * -------------------------------------
 * The timestamp comes from `nowMs()` (lib/format/clock.ts), not
 * `Date.now()`.
 *
 * `nowMs()` returns the wall clock when the clock is not pinned, so
 * in PRODUCTION this is a real timestamp — which is the whole point
 * of a log. And when the clock IS pinned (CI, the container, the
 * screenshot sweep) the timestamp is deterministic, so a log-driven
 * assertion is reproducible.
 *
 * This also keeps the logger clear of the wall-clock guard
 * (`tests/unit/format/no-wall-clock-ages.test.ts`) without needing an
 * allow-list entry: `nowMs()` is not `Date.now()`.
 *
 * THE CONTEXT IS RESOLVED LAZILY, AND NEVER THROWS
 * ------------------------------------------------
 * `getRequestId()` (lib/platform/request-context.ts) reads
 * `next/headers`, which is async and throws outside a request scope.
 *
 * The logger therefore does NOT import `next/headers` and does NOT
 * make its API async. A logger that can reject is a logger that can
 * mask the error it was called to report — the call site would need
 * its own try/catch, and a forgotten one would turn a handled
 * database error into an unhandled rejection.
 *
 * Instead the caller supplies the context it already has, and the
 * logger fills in what it can from an ambient context that a
 * middleware-free caller may leave unset.
 *
 * EDGE SAFETY
 * -----------
 * This module imports NOTHING from `next/headers` and nothing from
 * `node:` — so it is safe to import from an Edge-reachable module.
 * It DOES import `next/headers` indirectly? No: it does not. It
 * takes the request id as a PARAMETER.
 */

import { nowIso } from '@/lib/format/clock';

/**
 * The severity levels, in increasing order.
 *
 * `silent` is not a level — it is the THRESHOLD that suppresses
 * everything, which is what `LOG_LEVEL=silent` sets.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent';

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100,
};

/**
 * The fields every log line carries when they are known.
 *
 * All optional except `msg`: a log line with no message is noise.
 */
export interface LogContext {
  /** The correlation id — the SAME string the middleware stamped. */
  requestId?: string | null;
  /** The acting role, when the call site knows it. */
  role?: string | null;
  /** The request method, e.g. `POST`. */
  method?: string | null;
  /** The request path, e.g. `/api/v1/auth/register`. */
  path?: string | null;
  /** The acting user id, when the call site knows it. */
  userId?: string | null;
  /** The city the request was scoped to. */
  cityId?: string | null;
}

/**
 * The structured payload of one log line.
 *
 * `msg` is required. Everything else is optional and is simply
 * omitted from the output when absent — an absent field and a field
 * set to `null` mean the same thing here, so they are not
 * distinguished.
 */
export interface LogFields extends LogContext {
  /** The error's message, if there is one. */
  err?: string | null;
  /** The error's stack, if there is one. */
  stack?: string | null;
  /** Anything else the call site wants to record. */
  [key: string]: unknown;
}

/**
 * The threshold below which lines are dropped.
 *
 * Resolved ONCE per process, at module load. A log level that
 * changes mid-run would make the log harder to reason about, and the
 * environment variable does not change mid-run either.
 */
function threshold(): LogLevel {
  const raw = (
    typeof process !== 'undefined' ? process.env.CITYFIX_LOG_LEVEL : undefined
  )?.trim()
    ?.toLowerCase();

  if (raw && raw in LEVEL_ORDER) return raw as LogLevel;
  // The default: `info` in production, `debug` in development.
  //
  // `debug` locally because a developer wants the detail; `info` in
  // production because `debug` lines are chatty and cost money in a
  // log aggregator's ingest.
  const dev = process.env.NODE_ENV !== 'production';
  return dev ? 'debug' : 'info';
}

let cachedThreshold: LogLevel | null = null;

function activeThreshold(): LogLevel {
  if (cachedThreshold === null) cachedThreshold = threshold();
  return cachedThreshold;
}

/**
 * Reset the cached threshold.
 *
 * Only for tests — the threshold is read once per process on purpose,
 * so a test that changes `CITYFIX_LOG_LEVEL` needs a way to make the
 * module notice.
 */
export function resetLogLevelForTests(): void {
  cachedThreshold = null;
}

/**
 * Whether a line at `level` would be emitted.
 *
 * Exported so a caller can cheaply skip building an expensive
 * context — e.g. `if (isLevelEnabled('debug')) { ... }`.
 */
export function isLevelEnabled(level: LogLevel): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[activeThreshold()];
}

/**
 * The sink a line is written to.
 *
 * Split out so a test can capture the output without monkey-patching
 * the global `console` — the console object is shared process-wide,
 * and a test that replaces it can race another test that asserts on
 * it.
 *
 * The level is passed as a SECOND argument rather than parsed back
 * out of the serialised line: the default sink needs it to choose a
 * stream, and re-reading it out of the JSON would be a pointless
 * round trip through a regex.
 */
export type LogSink = (line: string, level: LogLevel) => void;

/**
 * The default sink: one JSON line on stderr for `error` and `warn`,
 * and on stdout for everything else.
 *
 * The split matters in a container: a platform that separates the two
 * streams can route errors to an alerting pipeline and leave the
 * rest for the general log, without parsing the message to decide.
 */
const defaultSink: LogSink = (line, level) => {
  if (level === 'error' || level === 'warn') {
    console.error(line);
  } else {
    console.log(line);
  }
};

/**
 * The sink in use. Replaceable for tests.
 */
let sink: LogSink = defaultSink;

/**
 * Replace the sink. Returns a function that restores the previous one.
 *
 * For tests only.
 */
export function setLogSink(next: LogSink): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

/**
 * The field ORDER of a log line.
 *
 * Fixed, so two lines from different routes are visually diffable
 * and a human scanning a log sees the same shape every time. The
 * order is: the essentials first (when, how bad, what), then the
 * context (which request, which actor, where), then the specifics.
 */
const FIELD_ORDER = [
  'ts',
  'level',
  'msg',
  'requestId',
  'role',
  'method',
  'path',
  'userId',
  'cityId',
  'err',
  'stack',
] as const;

/**
 * Build the log record.
 *
 * Split from `write` so the record can be asserted on directly, in a
 * test, without capturing console output.
 */
export function buildRecord(
  level: LogLevel,
  msg: string,
  fields?: LogFields,
): Record<string, unknown> {
  const record: Record<string, unknown> = {
    ts: nowIso(),
    level,
    msg,
  };

  // The known fields, in the fixed order. A field whose value is
  // `undefined` or `null` is omitted — an absent field and a null
  // field mean the same thing, and emitting `"role":null` on every
  // line adds noise for no information.
  for (const key of FIELD_ORDER) {
    if (key === 'ts' || key === 'level' || key === 'msg') continue;
    const value = fields?.[key];
    if (value === undefined || value === null) continue;
    record[key] = value;
  }

  // The call-site extras, in insertion order.
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (key in record) continue;
    if ((FIELD_ORDER as readonly string[]).includes(key)) continue;
    if (value === undefined || value === null) continue;
    record[key] = value;
  }

  return record;
}

/**
 * Write one log line.
 *
 * Never throws. A logger that throws is worse than no logger: the
 * call site is reporting a failure, and the logger would replace
 * that failure with a different one.
 */
export function write(level: LogLevel, msg: string, fields?: LogFields): void {
  try {
    if (!isLevelEnabled(level)) return;
    const record = buildRecord(level, msg, fields);
    sink(JSON.stringify(record), level);
  } catch {
    // A field that cannot be serialised (a circular object, a
    // BigInt) must not take the request down. Drop the line
    // entirely — a partial log line is worse than a missing one,
    // because it looks like it was written.
  }
}

/**
 * The level-specific writers.
 *
 * `logger.error('msg', { userId })` reads better at the call site
 * than `write('error', 'msg', { userId })`, and it makes the level
 * greppable — `logger.error(` is a single search string.
 */
export const logger = {
  debug: (msg: string, fields?: LogFields) => write('debug', msg, fields),
  info: (msg: string, fields?: LogFields) => write('info', msg, fields),
  warn: (msg: string, fields?: LogFields) => write('warn', msg, fields),
  error: (msg: string, fields?: LogFields) => write('error', msg, fields),
};

/**
 * The fields of an `Error`, ready to spread into a log call.
 *
 * `err` is the message and `stack` the stack, under the names the
 * record uses — so `logger.error('x failed', errorFields(e))` puts
 * them in the right places without the call site having to remember
 * the mapping.
 *
 * An `Error` is not spread directly because `message` and `stack`
 * are non-enumerable on `Error` instances, so `{ ...e }` yields an
 * EMPTY object — a mistake that silently drops the message.
 */
export function errorFields(
  err: unknown,
): { err?: string; stack?: string } {
  if (err instanceof Error) {
    return { err: err.message, stack: err.stack };
  }
  if (typeof err === 'string') return { err };
  if (err === undefined || err === null) return {};
  try {
    return { err: JSON.stringify(err) ?? String(err) };
  } catch {
    return { err: String(err) };
  }
}
