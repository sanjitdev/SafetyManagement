/**
 * No wall clock in a RENDERED age (tests/unit/format/no-wall-clock-ages.test.ts).
 *
 * ── The defect this guards against ────────────────────────────────────────
 *
 * A rendered age — "3 days ago", "12 min ago", an SLA countdown's
 * remaining hours — must be computed against the PINNED clock
 * (`nowMs()` from `lib/format/clock.ts`), not `Date.now()`.
 *
 * This is not a hypothetical. It is exactly what happened:
 *
 *   - The dev store seeds a ticket's `createdAt` from the pinned
 *     clock, so the SAME absolute timestamp comes out on every run.
 *   - The RENDERER read `Date.now()`, the wall clock.
 *   - So the rendered age drifted by exactly "the time since the
 *     baseline was captured", and a committed visual baseline could
 *     only ever hold for the day it was taken.
 *
 * The route-spec suite proved it: `10-dispatcher-queue-light` read
 * "14 day ago" on the day it was captured and "17 day ago" three
 * days later, failing on 6% of its pixels — every one of them a
 * changed character in a timestamp.
 *
 * The baseline that captured those PNGs was generated on
 * 2026-11-17 with a wall-clock renderer, so it embedded "14 day ago".
 * The fix makes the renderer read the pin, so the page now correctly
 * says "2 day ago" — and the baseline must be regenerated.
 *
 * ── Why a test and not a lint rule ───────────────────────────────────────
 *
 * A lint rule would have to guess whether a given `Date.now()` feeds
 * an age or a security decision, and getting that wrong either
 * blocks legitimate work or misses the real defect. This test
 * instead takes an EXPLICIT allow-list of the places where the wall
 * clock is correct, and fails on anything else.
 *
 * The allow-list is the interesting part: it is a record of every
 * place the product deliberately reads the real clock, and why. A
 * new entry is a decision someone made and can review.
 *
 * ── What is legitimately on the wall clock ───────────────────────────────
 *
 * `lib/format/clock.ts` itself says it: "Do NOT use this for
 * security or liveness decisions — session expiry, rate limiting
 * and lockouts must run on the real clock even under a pinned test
 * harness, or a frozen clock would freeze those too."
 *
 * So the allow-list is:
 *
 *   1. ID GENERATION — a slug or a cuid that must be unique. The
 *      wall clock is one source of entropy among several.
 *   2. EXPIRY AND TTL — a session, an OTP, a WebAuthn challenge, a
 *      cache entry. These must lapse in REAL time even under a
 *      pinned harness; a frozen clock would freeze them alive.
 *   3. RATE LIMITING AND LOCKOUT — a throttle that never recovers
 *      is a lockout with no key.
 *   4. INTERACTION TIMING — how long the citizen has had the OTP
 *      form open, measured from a mount effect. It is a duration
 *      between two wall-clock instants, not an age of a stored row.
 *
 * ── The scanner tracks block comments ────────────────────────────────────
 *
 * A MENTION of `Date.now()` inside a comment is not a READ, and the
 * comments in this codebase discuss the wall clock at length — the
 * pinned clock's own docstring explains why it must not be used for
 * ages. Counting those would make the guard cry wolf.
 *
 * The scanner therefore tracks block-comment STATE across lines, so a
 * mention on any line of a multi-line docblock is ignored. It was
 * line-based before, and that produced a false positive on
 * `lib/platform/logger.ts` — a file that does not read the wall clock
 * at all, whose docblock merely mentions it. See the scanner's own
 * docblock, and the scanner tests at the bottom of this file.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** The repository root — this file lives at tests/unit/format/. */
const REPO_ROOT = join(__dirname, '..', '..', '..');

/**
 * The directories that hold rendered code.
 *
 * `tests/` and `scripts/` are excluded on purpose: a SPEC may read
 * the wall clock (it is measuring something about the clock), and a
 * SCRIPT may be a one-shot tool that has no baseline to protect.
 */
const SCANNED_ROOTS = ['app', 'components', 'lib'] as const;

/**
 * The places where the wall clock is CORRECT.
 *
 * Each entry is a file path (relative to the repo root, POSIX
 * separators) with the reason. The file may use the wall clock any
 * number of times; the reason is what a reviewer reads.
 *
 * Adding an entry is a decision. Do not add one to silence a
 * warning without understanding why the wall clock is right there.
 */
const ALLOWED: Record<string, string> = {
  // ── ID GENERATION ──────────────────────────────────────────────────────
  'app/admin/cities/[id]/setup/page.tsx':
    'a template slug that must be unique — entropy, not an age',
  'app/api/v1/admin/cities/[id]/users/import/route.ts':
    'a generated user id — entropy, not an age',
  'app/api/v1/admin/cities/[id]/users/route.ts':
    'a generated user id — entropy, not an age',
  'lib/storage/blob.ts':
    'a blob key — entropy, not an age (the `crypto.randomUUID` path is the primary source)',

  // ── EXPIRY AND TTL ─────────────────────────────────────────────────────
  'app/api/v1/auth/send-otp/route.ts':
    'the OTP resend cooldown and the OTP TTL — these must lapse in real time',
  'lib/auth/session.ts': 'the session TTL — a session must expire in real time',
  'lib/auth/webauthn.ts':
    'the WebAuthn challenge TTL — a challenge must expire in real time',
  'lib/dev-session.ts': 'the dev session TTL — a session must expire in real time',
  'lib/crew/cache.ts':
    'the offline cache TTL — a cached row must go stale in real time',
  'components/SessionProvider.tsx':
    'the session-status cache TTL — the client must re-check in real time',
  'lib/admin/users.ts':
    'the session-expiry liveness check — a session must lapse in real time',

  // ── RATE LIMITING AND LOCKOUT ──────────────────────────────────────────
  'lib/platform/rate-limit.ts':
    'the token bucket — a throttle that never recovers is a lockout with no key',
  'lib/auth/login-lockout.ts':
    'the login lockout — a lockout that never lifts locks the account out forever',

  // ── INTERACTION TIMING ─────────────────────────────────────────────────
  'app/verify-otp/page.tsx':
    'how long the OTP form has been open, measured from a mount effect',
  'lib/crew/write-queue.ts':
    'the write queue\'s own drain interval — a queue that never drains is a stuck write',
  'app/api/health/route.ts':
    'the probe\'s own duration — it measures how long the database took to answer, so it must read the real clock, not the pinned seed clock',

  // ── IDENTIFIERS ────────────────────────────────────────────────────────
  'lib/platform/request-id.ts':
    'the last-resort request-id fallback (used only when WebCrypto is absent) — an id must be unique per request in REAL time, so the pinned seed clock would mint the same id twice',

  // ── THE PINNED CLOCK ITSELF ────────────────────────────────────────────
  'lib/format/clock.ts':
    'the pinned clock itself — this is where the fallback to the wall clock lives',
};

/** Every source file under a scanned root, recursively. */
function sourceFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'node_modules' || entry === '.next' || entry === '.git') continue;
      const full = join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
        out.push(full);
      }
    }
  };
  walk(root);
  return out;
}

/** The repo-relative path, with POSIX separators. */
function repoRelative(full: string): string {
  return relative(REPO_ROOT, full).split(sep).join('/');
}

/**
 * The `Date.now()` occurrences in a file, with the line number and
 * the source line.
 *
 * THE SCANNER IS STATEFUL, NOT LINE-BASED
 * ---------------------------------------
 * A line-based scan cannot tell a read from a MENTION, because a
 * mention can live on any line of a multi-line comment:
 *
 *     /**
 *      * The timestamp comes from `nowMs()`, not `Date.now()`.
 *      * `nowMs()` is the wall clock when the clock is not pinned.
 *      * (end of comment)
 *
 * The third line is inside a block comment and is NOT a read — but a
 * line-based scan sees only `* The timestamp comes from...`, finds no
 * `//` and no `*` + `/`, and counts it.
 *
 * That is not hypothetical: `lib/platform/logger.ts` failed this guard
 * for exactly this reason, on a file that does NOT read the wall clock
 * at all. The guard's own docblock had the same shape and got away
 * with it only because the pinned clock's docstring mentions
 * `Date.now()` on a line that happens to end differently.
 *
 * So the scanner TRACKS BLOCK-COMMENT STATE across lines: a line that
 * opens a block comment opens a comment that runs until a line
 * containing the closing marker, and every line in between is a
 * comment.
 *
 * The TEMPLATE-literal rule is preserved: a template literal is NOT
 * stripped, because `` `tpl-${Date.now()}` `` really does read the
 * clock — and it is CODE, so it is not inside a comment and the
 * scanner still sees it.
 */
function wallClockReads(file: string): Array<{ line: number; text: string }> {
  const source = readFileSync(file, 'utf8');
  const lines = source.split(/\r?\n/);
  const hits: Array<{ line: number; text: string }> = [];

  // Are we inside a block comment? Carried across lines.
  let inBlockComment = false;

  lines.forEach((text, index) => {
    const line = text;

    // ── Step 1: are we inside a block comment? ────────────────────
    //
    // If we are, the line is a comment UNLESS it closes the comment
    // — and the part AFTER the close is code.
    if (inBlockComment) {
      const close = line.indexOf('*/');
      if (close === -1) return; // wholly inside the comment
      // The comment ends here. The REST of the line is code.
      const after = line.slice(close + 2);
      inBlockComment = false;
      if (!after.includes('Date.now()')) return;
      // Fall through: check the code part of the line.
      if (codePart(after).includes('Date.now()')) {
        hits.push({ line: index + 1, text: line.trim() });
      }
      return;
    }

    // ── Step 2: does this line OPEN a block comment? ──────────────
    const open = line.indexOf('/*');
    if (open !== -1) {
      const close = line.indexOf('*/', open + 2);
      if (close === -1) {
        // The comment runs on to the next line(s).
        inBlockComment = true;
        // The part BEFORE the `/*` is still code.
        const before = line.slice(0, open);
        if (codePart(before).includes('Date.now()')) {
          hits.push({ line: index + 1, text: line.trim() });
        }
        return;
      }
      // The block comment opens and closes on this line. The code
      // parts are before the `/*` and after the `*/`.
      const before = line.slice(0, open);
      const after = line.slice(close + 2);
      if (
        codePart(before).includes('Date.now()') ||
        codePart(after).includes('Date.now()')
      ) {
        hits.push({ line: index + 1, text: line.trim() });
      }
      return;
    }

    // ── Step 3: an ordinary line ──────────────────────────────────
    //
    // A `//` comment runs to the end of the line, so everything
    // before the first `//` is code.
    const beforeLineComment = line.split('//')[0];
    if (codePart(beforeLineComment).includes('Date.now()')) {
      hits.push({ line: index + 1, text: line.trim() });
    }
  });

  return hits;
}

/**
 * The CODE part of a line — with the string literals removed.
 *
 * Only SINGLE-QUOTED and DOUBLE-QUOTED strings are stripped. A
 * TEMPLATE literal is NOT stripped: `${Date.now()}` inside a template
 * is CODE — `` `tpl-${Date.now()}` `` really does read the clock —
 * and stripping it would hide a genuine read.
 */
function codePart(text: string): string {
  return text.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
}

describe('no wall clock in a rendered age', () => {
  it('every file that reads the wall clock is on the allow-list', () => {
    const offenders: string[] = [];
    const allowListHits = new Map<string, string[]>();

    for (const root of SCANNED_ROOTS) {
      const dir = join(REPO_ROOT, root);
      for (const file of sourceFiles(dir)) {
        const rel = repoRelative(file);
        const hits = wallClockReads(file);
        if (!hits.length) continue;
        if (rel in ALLOWED) {
          allowListHits.set(rel, hits.map((h) => `L${h.line}: ${h.text}`));
        } else {
          offenders.push(
            `${rel}\n${hits.map((h) => `    L${h.line}: ${h.text}`).join('\n')}`,
          );
        }
      }
    }

    expect(
      offenders.join('\n\n'),
      offenders.length
        ? [
          'These files read the wall clock but are not on the allow-list.',
          '',
          'A wall-clock read is CORRECT for an id, an expiry, a rate limit',
          'or an interaction duration. It is WRONG for anything that renders',
          'an age — that must read `nowMs()` from `lib/format/clock.ts`,',
          'because the seed is pinned and a wall-clock renderer drifts away',
          'from it by exactly the time since the baseline was captured.',
          '',
          'Either fix the read (use `nowMs()`), or — if the wall clock is',
          'genuinely right there — add the file to ALLOWED in this test with',
          'a reason a reviewer can check.',
        ].join('\n')
        : undefined,
    ).toBe('');
  });

  it('the allow-list has no stale entries', () => {
    // An allow-list entry for a file that no longer exists (or that no
    // longer reads the wall clock) is dead weight: it looks like a
    // decision someone made, and hides the fact that the decision no
    // longer applies.
    const stale: string[] = [];
    for (const rel of Object.keys(ALLOWED)) {
      const full = join(REPO_ROOT, rel.split('/').join(sep));
      let exists = true;
      try {
        statSync(full);
      } catch {
        exists = false;
      }
      if (!exists) {
        stale.push(`${rel} — the file no longer exists`);
        continue;
      }
      if (!wallClockReads(full).length) {
        stale.push(`${rel} — the file no longer reads the wall clock`);
      }
    }
    expect(
      stale.join('\n'),
      stale.length
        ? 'These allow-list entries are stale. Remove them:\n\n' + stale.join('\n')
        : undefined,
    ).toBe('');
  });

  it('every allow-list entry carries a reason', () => {
    const bare = Object.entries(ALLOWED)
      .filter(([, reason]) => !reason || reason.trim().length < 10)
      .map(([file]) => file);
    expect(
      bare.join(', '),
      bare.length
        ? 'These allow-list entries have no usable reason: ' + bare.join(', ')
        : undefined,
    ).toBe('');
  });
});

/**
 * The scanner itself.
 *
 * The scanner is the load-bearing part of this guard: if it cannot
 * tell a READ from a MENTION, the guard is either useless (it misses
 * every real read) or unusable (it flags every docblock that talks
 * about the wall clock).
 *
 * These tests drive the scanner against synthetic sources, so the
 * behaviour is pinned independently of whatever the codebase happens
 * to contain today.
 */
describe('the wall-clock scanner', () => {
  /** Scan a synthetic source. */
  function scan(source: string): Array<{ line: number; text: string }> {
    const file = join(
      REPO_ROOT,
      'tests',
      'unit',
      'format',
      'tmp-wall-clock-scanner-fixture.ts',
    );
    writeFileSync(file, source, 'utf8');
    try {
      return wallClockReads(file);
    } finally {
      rmSync(file, { force: true });
    }
  }

  it('finds a plain read', () => {
    const hits = scan('const t = Date.now();\n');
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(1);
  });

  it('ignores a mention in a LINE comment', () => {
    const hits = scan('// do not use Date.now() here\nconst t = 1;\n');
    expect(hits).toHaveLength(0);
  });

  it('ignores a mention in a BLOCK comment', () => {
    const hits = scan('/**\n * Uses Date.now() internally.\n */\nconst t = 1;\n');
    expect(hits).toHaveLength(0);
  });

  it('ignores a mention on a block-comment CONTINUATION line', () => {
    // This is the case the line-based scanner got wrong. The mention
    // is on the SECOND line of a block comment — no `//`, no `*/` on
    // that line — so a line-based scan counted it as a read.
    const hits = scan(
      '/**\n * The timestamp comes from `nowMs()`, not `Date.now()`.\n */\nconst t = 1;\n',
    );
    expect(hits).toHaveLength(0);
  });

  it('ignores a mention on a DEEPLY nested continuation line', () => {
    const hits = scan(
      '/**\n * A.\n *\n *   B says Date.now() is wrong here.\n *\n * C.\n */\nconst t = 1;\n',
    );
    expect(hits).toHaveLength(0);
  });

  it('finds a read that comes AFTER a block comment closes', () => {
    const hits = scan('/**\n * A comment.\n */\nconst t = Date.now();\n');
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(4);
  });

  it('finds a read on the SAME line as a closed block comment', () => {
    const hits = scan('/** A. */ const t = Date.now();\n');
    expect(hits).toHaveLength(1);
  });

  it('finds a read that comes BEFORE a block comment opens', () => {
    const hits = scan('const t = Date.now(); /* A. */\n');
    expect(hits).toHaveLength(1);
  });

  it('finds a read inside a template literal', () => {
    // A template literal is CODE. `${Date.now()}` really does read
    // the clock, so stripping templates would hide a genuine read.
    const hits = scan('const id = `tpl-${Date.now()}`;\n');
    expect(hits).toHaveLength(1);
  });

  it('ignores a mention inside a quoted string', () => {
    const hits = scan('const s = "call Date.now() first";\n');
    expect(hits).toHaveLength(0);
  });

  it('ignores a mention inside a single-quoted string', () => {
    const hits = scan("const s = 'call Date.now() first';\n");
    expect(hits).toHaveLength(0);
  });

  it('finds a read after a string that mentions the clock', () => {
    const hits = scan(
      'const s = "Date.now() is banned"; const t = Date.now();\n',
    );
    expect(hits).toHaveLength(1);
  });

  it('handles a file with no clock read at all', () => {
    const hits = scan('export const x = 1;\n');
    expect(hits).toHaveLength(0);
  });
});
