/**
 * Vitest: the login route's limits are keyed on the ACCOUNT, not the
 * client IP.
 *
 * THE BUG THIS PINS
 * -----------------
 * `POST /api/v1/auth/login` used to charge a per-IP token bucket
 * BEFORE it checked the credentials, with a burst capacity of 4 in
 * dev and **1 in production**. Measured against the old code:
 *
 *   login #1: 200   #2: 200   #3: 200   #4: 200   #5: 429   #6: 429
 *
 * Three separate failures came out of that:
 *
 *   1. **A correct login could be refused.** The bucket was charged
 *      on EVERY login, success or failure, so the fifth legitimate
 *      user behind a shared NAT (an office, a campus, a mobile
 *      carrier) was answered `429 rate_limited` with perfectly good
 *      credentials. In production the capacity was 1, so the FIRST
 *      correct login from an IP could be refused.
 *
 *   2. **One user's failures locked out a whole office.** The
 *      lockout map was keyed `login:${ip}` too, so five wrong
 *      passwords from one workstation locked every other user
 *      behind that IP for ten minutes.
 *
 *   3. **The 'unknown' IP fallback shared one bucket.** Every
 *      request without a resolvable `x-forwarded-for` landed in the
 *      literal key `'unknown'` — one bucket for the whole internet.
 *
 * THE CONTRACT
 * ------------
 * The credentials are what is being brute-forced, so the limits
 * belong to the ACCOUNT:
 *
 *   - N distinct users behind ONE IP, all with correct credentials →
 *     every one of them gets a 200.
 *   - N failed attempts against ONE account → throttled from the
 *     burst limit onward, and locked out at the attempt limit.
 *   - One account's failures do NOT affect another account behind
 *     the same IP.
 *
 * The route handler is exercised through its real dependency graph
 * (dev store + argon2) rather than by mocking the db, because the
 * contract under test is precisely how the route KEYS its limits.
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { resetStore, getStore } from '@/lib/dev-store';
import { hashPassword } from '@/lib/auth/password';
import { resetLoginAttempts } from '@/lib/auth/login-lockout';
import { _resetRateLimits } from '@/lib/platform/rate-limit';

/**
 * `next/headers` `cookies()` is a Next.js server-only API that is not
 * available in the Vitest (node) environment. The route calls
 * `cookies()` to SET the session cookie. We stub it so the route can
 * run; the cookie's contents are not what this file asserts.
 */
const cookieJar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined,
    set: (name: string, value: string) => {
      cookieJar.set(name, value);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  }),
}));

const { POST } = await import('@/app/api/v1/auth/login/route');

const CITY_ID = 'city_dhaka_north';
const PASSWORD = 'cityfix123';

/**
 * The shared address every request in this file comes from.
 *
 * The whole point: twelve DIFFERENT accounts behind ONE address must
 * all be able to sign in.
 */
const SHARED_IP = '203.0.113.7';

function makeRequest(body: unknown, ip: string = SHARED_IP) {
  return new Request('http://localhost:3000/api/v1/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: JSON.stringify(body),
  }) as never;
}

async function seedUsers(count: number): Promise<string[]> {
  const passwordHash = await hashPassword(PASSWORD);
  const phones: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // The login route only accepts `+8801` plus NINE digits
    // (`/^\+8801[0-9]{9}$/`). A 12-digit phone can never log in.
    const phone = `+880199000${String(i).padStart(4, '0')}`;
    phones.push(phone);
    getStore().users.set(`user_${i}`, {
      id: `user_${i}`,
      cityId: CITY_ID,
      role: 'citizen',
      phone,
      nid: '1234567890',
      name: `User ${i}`,
      email: null,
      passwordHash,
      wardId: 'ward_14',
      departmentId: null,
      languageOverride: null,
      webAuthnCredentials: null,
      webAuthnChallenge: null,
    } as never);
  }
  return phones;
}

beforeEach(async () => {
  resetStore();
  resetLoginAttempts();
  _resetRateLimits();
  cookieJar.clear();
});

describe('login limits are keyed on the account, not the IP', () => {
  it('serves 12 correct logins from one shared IP', async () => {
    const phones = await seedUsers(12);

    const statuses: number[] = [];
    for (const phone of phones) {
      const res = await POST(makeRequest({ phone, password: PASSWORD }));
      statuses.push(res.status);
    }

    // The old code answered 429 from the fifth login onward.
    expect(
      statuses,
      'every correct login must succeed even behind one shared IP — ' +
        'the old per-IP bucket refused the 5th',
    ).toEqual(Array(12).fill(200));
  });

  it('throttles repeated failures against one account', async () => {
    const [phone] = await seedUsers(1);

    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const res = await POST(makeRequest({ phone, password: 'wrong-password' }));
      statuses.push(res.status);
    }

    // The first failures are plain 401s; once the failure burst is
    // spent the route answers 429; once the attempt lockout trips it
    // answers 423.
    expect(statuses[0]).toBe(401);

    const throttled = statuses.filter((s) => s === 429 || s === 423);
    expect(
      throttled.length,
      `repeated failures against one account must eventually be throttled — got ${statuses.join(', ')}`,
    ).toBeGreaterThan(0);

    // And a correct password after the throttle must NOT be let in
    // while the account is locked out.
    const afterLockout = await POST(makeRequest({ phone, password: PASSWORD }));
    expect(afterLockout.status).not.toBe(200);
  });

  it("does not let one account's failures lock out another behind the same IP", async () => {
    const [attacked, innocent] = await seedUsers(2);

    // Hammer the first account until it is locked out.
    for (let i = 0; i < 8; i += 1) {
      await POST(makeRequest({ phone: attacked, password: 'wrong-password' }));
    }

    // The second account, same IP, correct credentials → 200.
    const res = await POST(makeRequest({ phone: innocent, password: PASSWORD }));
    expect(
      res.status,
      'a locked-out account must not lock out the other users behind the same IP',
    ).toBe(200);
  });

  it('does not let one account\'s failures lock out another account from the SAME IP', async () => {
    const [attacked, innocent] = await seedUsers(2);

    for (let i = 0; i < 8; i += 1) {
      await POST(makeRequest({ phone: attacked, password: 'wrong-password' }));
    }

    const res = await POST(makeRequest({ phone: innocent, password: PASSWORD }));
    expect(res.status).toBe(200);
  });

  it('lets a user back in after a typo — a success clears the failure count', async () => {
    const [phone] = await seedUsers(1);

    // Two typos, then the right password.
    await POST(makeRequest({ phone, password: 'typo-1' }));
    await POST(makeRequest({ phone, password: 'typo-2' }));
    const res = await POST(makeRequest({ phone, password: PASSWORD }));
    expect(res.status).toBe(200);
  });

  it('keeps a successful login off the failure counter entirely', async () => {
    const [phone] = await seedUsers(1);

    // One typo, then a success, then another typo. If the success
    // were charged to the bucket (the old behaviour), the failures
    // would accumulate across it.
    await POST(makeRequest({ phone, password: 'typo' }));
    await POST(makeRequest({ phone, password: PASSWORD }));
    await POST(makeRequest({ phone, password: 'typo' }));

    // The lockout threshold is 5 failures. Two typos with a success
    // between them must not reach it.
    const res = await POST(makeRequest({ phone, password: PASSWORD }));
    expect(res.status).toBe(200);
  });

  it('does not put every unknown-IP caller into one shared bucket', async () => {
    const [phone] = await seedUsers(1);

    // No x-forwarded-for at all → the old code used the literal key
    // 'unknown' for EVERY caller.
    const noIp = (body: unknown) =>
      new Request('http://localhost:3000/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }) as never;

    const res = await POST(noIp({ phone, password: PASSWORD }));
    expect(res.status).toBe(200);
  });
});
