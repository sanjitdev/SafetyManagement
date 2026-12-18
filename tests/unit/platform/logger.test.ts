/**
 * Vitest: the structured logger (tests/unit/platform/logger.test.ts).
 *
 * ## Why this test exists
 *
 * The logger replaces seven `console.error` calls with a JSON-lines
 * sink. A logger is easy to write and easy to write WRONG in ways
 * that are invisible until an incident:
 *
 *   - If it drops the request-id, the log line cannot be joined to
 *     the request that caused it — which defeats the entire reason
 *     the request-id middleware exists.
 *   - If it does not honour the level threshold, a production
 *     deployment fills its log bill with `debug` lines and the
 *     `error` lines become impossible to find.
 *   - If it THROWS on an unserialisable field, the logger replaces
 *     the error it was called to report with a different one — and
 *     the original error is lost.
 *   - If it drops the `null` vs `undefined` distinction wrongly, the
 *     output is noisy; if it keeps `null` fields, every line carries
 *     a wall of `"role":null`.
 *   - If it drops the error's `stack`, the log says WHAT failed but
 *     not WHERE — and `{ ...err }` does NOT work, because `message`
 *     and `stack` are non-enumerable on an `Error`.
 *
 * So all of those are pinned here.
 *
 * ## Proof that this test can fail
 *
 * The mutation used to prove this file is load-bearing: make
 * `buildRecord` return the fields in a plain `Object.entries` order
 * with no fixed field order, and make `write` let an exception
 * propagate. Several tests then fail. See the commit message.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildRecord,
  errorFields,
  isLevelEnabled,
  logger,
  resetLogLevelForTests,
  setLogSink,
  write,
  type LogLevel,
} from '@/lib/platform/logger';

/**
 * The captured lines.
 *
 * The sink is replaced rather than `console.log` being monkey-patched,
 * because the console object is process-wide: a test that replaces it
 * can race another test asserting on it.
 */
let captured: Array<{ line: string; level: LogLevel }> = [];
let restoreSink: (() => void) | null = null;

beforeEach(() => {
  captured = [];
  restoreSink = setLogSink((line, level) => {
    captured.push({ line, level });
  });
  resetLogLevelForTests();
  // The default threshold is `debug` outside production, so every
  // level is emitted unless a test says otherwise.
  delete process.env.CITYFIX_LOG_LEVEL;
});

afterEach(() => {
  restoreSink?.();
  restoreSink = null;
  delete process.env.CITYFIX_LOG_LEVEL;
  resetLogLevelForTests();
});

/** The parsed JSON of the last captured line. */
function lastRecord(): Record<string, unknown> {
  expect(captured.length).toBeGreaterThan(0);
  return JSON.parse(captured[captured.length - 1].line) as Record<string, unknown>;
}

describe('the log record', () => {
  it('is one JSON object per line', () => {
    logger.error('user.create failed', { userId: 'user_1a2b' });

    expect(captured).toHaveLength(1);
    // A JSON-lines line must not contain a newline — that would
    // split it into two lines in a log aggregator and break both.
    expect(captured[0].line).not.toContain('\n');
    expect(() => JSON.parse(captured[0].line)).not.toThrow();
  });

  it('carries the level and the message', () => {
    logger.warn('P2002 race', { target: ['cityId', 'phone'] });

    const record = lastRecord();
    expect(record.level).toBe('warn');
    expect(record.msg).toBe('P2002 race');
  });

  it('carries the request-id, the role and the path', () => {
    // These are the three fields that make a log line joinable to a
    // request. Without them the line is a free-text sentence.
    logger.info('ticket.created', {
      requestId: 'req-abc-123',
      role: 'dispatcher',
      method: 'POST',
      path: '/api/v1/tickets',
      userId: 'user_9',
      cityId: 'city_dhaka_north',
    });

    const record = lastRecord();
    expect(record.requestId).toBe('req-abc-123');
    expect(record.role).toBe('dispatcher');
    expect(record.method).toBe('POST');
    expect(record.path).toBe('/api/v1/tickets');
    expect(record.userId).toBe('user_9');
    expect(record.cityId).toBe('city_dhaka_north');
  });

  it('omits absent fields rather than emitting nulls', () => {
    // Every line carrying a wall of `"role":null` is a wall of noise.
    logger.info('ping');

    const record = lastRecord();
    expect(record).not.toHaveProperty('requestId');
    expect(record).not.toHaveProperty('role');
    expect(record).not.toHaveProperty('path');
  });

  it('keeps the field order fixed', () => {
    // Two lines from different routes should be visually diffable.
    const record = buildRecord('error', 'boom', {
      path: '/x',
      role: 'admin',
      requestId: 'r-1',
      method: 'GET',
      cityId: 'c-1',
      userId: 'u-1',
    });

    expect(Object.keys(record)).toEqual([
      'ts',
      'level',
      'msg',
      'requestId',
      'role',
      'method',
      'path',
      'userId',
      'cityId',
    ]);
  });

  it('appends the call-site extras after the known fields', () => {
    const record = buildRecord('info', 'boom', {
      requestId: 'r-1',
      attempt: 3,
      source: 'twilio',
    });

    expect(Object.keys(record)).toEqual([
      'ts',
      'level',
      'msg',
      'requestId',
      'attempt',
      'source',
    ]);
  });

  it('does not let an extra field overwrite a known one', () => {
    // A caller passing `level` in the fields must not be able to
    // forge the level of the line.
    const record = buildRecord('error', 'boom', { level: 'debug' } as never);

    expect(record.level).toBe('error');
  });

  it('carries a timestamp', () => {
    logger.info('x');
    expect(typeof lastRecord().ts).toBe('string');
    expect(Number.isNaN(Date.parse(lastRecord().ts as string))).toBe(false);
  });
});

describe('the level threshold', () => {
  it('emits every level at the `debug` threshold', () => {
    process.env.CITYFIX_LOG_LEVEL = 'debug';
    resetLogLevelForTests();

    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');

    expect(captured.map((c) => c.level)).toEqual([
      'debug',
      'info',
      'warn',
      'error',
    ]);
  });

  it('drops the levels below the threshold', () => {
    process.env.CITYFIX_LOG_LEVEL = 'warn';
    resetLogLevelForTests();

    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');

    expect(captured.map((c) => c.level)).toEqual(['warn', 'error']);
  });

  it('drops everything at the `silent` threshold', () => {
    process.env.CITYFIX_LOG_LEVEL = 'silent';
    resetLogLevelForTests();

    logger.debug('a');
    logger.info('b');
    logger.warn('c');
    logger.error('d');

    expect(captured).toHaveLength(0);
  });

  it('falls back to the default when the level is nonsense', () => {
    // A typo in the env var must not silence the log entirely — a
    // deployment with `CITYFIX_LOG_LEVEL=debugg` should still log.
    process.env.CITYFIX_LOG_LEVEL = 'debugg';
    resetLogLevelForTests();

    logger.error('a');

    expect(captured).toHaveLength(1);
  });

  it('reports whether a level is enabled', () => {
    process.env.CITYFIX_LOG_LEVEL = 'warn';
    resetLogLevelForTests();

    expect(isLevelEnabled('debug')).toBe(false);
    expect(isLevelEnabled('info')).toBe(false);
    expect(isLevelEnabled('warn')).toBe(true);
    expect(isLevelEnabled('error')).toBe(true);
  });
});

describe('the logger never throws', () => {
  it('survives a circular field', () => {
    // A circular object cannot be serialised. If the logger let the
    // exception escape, it would replace the error it was called to
    // report with a TypeError — and lose the original.
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;

    expect(() => logger.error('boom', { circular })).not.toThrow();
  });

  it('survives a BigInt field', () => {
    expect(() => logger.error('boom', { big: 1n })).not.toThrow();
  });

  it('emits nothing at all when a field cannot be serialised', () => {
    // A half-written line is worse than no line: it looks like it
    // was recorded.
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    logger.error('boom', { circular });

    expect(captured).toHaveLength(0);
  });

  it('survives a sink that throws', () => {
    restoreSink?.();
    restoreSink = setLogSink(() => {
      throw new Error('the sink is broken');
    });

    expect(() => logger.error('boom')).not.toThrow();
  });
});

describe('errorFields', () => {
  it('extracts the message and the stack from an Error', () => {
    const err = new Error('connection refused');
    const fields = errorFields(err);

    expect(fields.err).toBe('connection refused');
    expect(typeof fields.stack).toBe('string');
    expect(fields.stack).toContain('connection refused');
  });

  it('does NOT rely on spreading the Error', () => {
    // `{ ...err }` is EMPTY — `message` and `stack` are
    // non-enumerable on an `Error`. A logger that spread the error
    // would silently lose both.
    const err = new Error('boom');
    expect(Object.keys({ ...err })).toHaveLength(0);
  });

  it('accepts a string', () => {
    expect(errorFields('plain failure').err).toBe('plain failure');
  });

  it('accepts a plain object', () => {
    expect(errorFields({ code: 'P2002' }).err).toContain('P2002');
  });

  it('returns nothing for undefined and null', () => {
    expect(errorFields(undefined)).toEqual({});
    expect(errorFields(null)).toEqual({});
  });

  it('survives a circular object', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    expect(() => errorFields(circular)).not.toThrow();
  });

  it('puts the error fields where the record expects them', () => {
    logger.error('user.create failed', {
      userId: 'user_1a2b',
      ...errorFields(new Error('connection refused')),
    });

    const record = lastRecord();
    expect(record.err).toBe('connection refused');
    expect(record.userId).toBe('user_1a2b');
  });
});

describe('write', () => {
  it('is the same function the level helpers use', () => {
    write('info', 'direct');

    expect(captured).toHaveLength(1);
    expect(lastRecord().msg).toBe('direct');
  });
});
