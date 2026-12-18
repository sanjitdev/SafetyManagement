/**
 * Unit tests for the dev store's `Crew` collection
 * (lib/dev-store.ts → `DevCrew` / `crews` / `db.crew`).
 *
 * ── WHY THIS TEST EXISTS ─────────────────────────────────────────
 *
 * `finalize.md` §6 BUG-6: the dev store could not represent a
 * `Crew` at all. `grep -n "crews" lib/dev-store.ts` returned zero
 * hits, so:
 *
 *   - `lib/admin/users-db.ts` → `listCityCrews` short-circuited to
 *     `[]` under `isDevStore()`, which pushed `lib/admin/users.ts` →
 *     `resolveCrews` onto its SYNTHESIS branch — the dev console
 *     invented crew names out of each member's (ward, department)
 *     pair, a code path production never takes;
 *   - `User.crewId` had nothing to point at;
 *   - every crew-assignment E2E spec validated a data model
 *     production does not have. A "passing" crew-assignment test
 *     proved very little.
 *
 * ── WHAT THIS TEST PROVES ───────────────────────────────────────
 *
 * Three layers, each of which can fail on its own:
 *
 *   1. STRUCTURAL PARITY — every scalar column of the Prisma
 *      `model Crew` has a field on the dev store's `DevCrew`
 *      interface. The schema is parsed out of
 *      `prisma/schema.prisma`, so a column added to the real model
 *      without a dev-store counterpart fails this test.
 *
 *   2. SEED PARITY — the dev store seeds the SAME teams the Prisma
 *      seed writes. `prisma/seed.ts` → `DHAKA_CREWS` is parsed out
 *      of the seed file and compared against the seeded rows: the
 *      same count, the same names, the same Bangla names and the
 *      same owning department. Two backends that disagree on the
 *      crew list render two different admin consoles.
 *
 *   3. REFERENTIAL INTEGRITY — every id a seeded row points at
 *      resolves to a REAL row in the dev store. A crew pointing at a
 *      user id that does not exist is WORSE than no crew at all: it
 *      looks like it works.
 *
 * ── WHY A TEST THAT CANNOT FAIL IS WORSE THAN NO TEST ──────────
 *
 * Layer 1 fails if the Prisma model grows a column the dev store
 * does not mirror. Layer 2 fails if the two seeds drift apart.
 * Layer 3 fails if a relation id dangles. Each was verified to
 * fail before the change (see the commit message) — the proof is
 * the "revert" step: delete the `crews` collection from the dev
 * store and this file fails at layer 1 and layer 2 immediately.
 */

import { describe, expect, it, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { devDb, getStore, resetStore, DEV_CITY_ID } from '@/lib/dev-store';

const SCHEMA = resolve(__dirname, '../../prisma/schema.prisma');
const SEED = resolve(__dirname, '../../prisma/seed.ts');
const DEV_STORE = resolve(__dirname, '../../lib/dev-store.ts');

beforeEach(() => {
  resetStore();
});

// ---------------------------------------------------------------------------
// 1. Structural parity — the dev store's `DevCrew` covers the real model
// ---------------------------------------------------------------------------

/** Pull the `model Crew { ... }` body out of the Prisma schema. */
function crewModelBlock(): string {
  const src = readFileSync(SCHEMA, 'utf8');
  const start = src.indexOf('model Crew {');
  expect(start, 'prisma/schema.prisma has no `model Crew` block').toBeGreaterThan(-1);
  const end = src.indexOf('\n}', start);
  expect(end, 'the `model Crew` block is not terminated').toBeGreaterThan(start);
  return src.slice(start, end);
}

/**
 * The relation model names that appear as a field type in
 * `model Crew`. A field whose type is one of these is a JOIN, not
 * a column carried on the crew row — the scalar it points at
 * (`cityId`, `departmentId`) is copied separately.
 */
const RELATION_TYPES = new Set(['City', 'Department', 'User']);

/**
 * The scalar columns of `model Crew`.
 *
 * A column is a `name Type` line, optionally with `?` and
 * optionally with trailing `@default(...)` / `@updatedAt`
 * attributes. A relation LIST (`users User[]`) is not a scalar.
 */
function crewScalarColumns(): string[] {
  const block = crewModelBlock();
  const names: string[] = [];
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('@@')) continue;
    if (line.startsWith('model ')) continue;
    const m =
      /^([a-z][a-zA-Z0-9_]*)\s+([A-Z][a-zA-Z0-9_]*)(\[\])?(\?)?(\s|$)/.exec(line);
    if (!m) continue;
    const [, name, type, isList] = m;
    if (isList) continue; // a relation list, not a column
    if (RELATION_TYPES.has(type)) continue; // a JOIN, not a column
    names.push(name);
  }
  return names;
}

/** The `DevCrew` interface body, read out of the dev store source. */
function devCrewInterfaceBlock(): string {
  const src = readFileSync(DEV_STORE, 'utf8');
  const start = src.indexOf('export interface DevCrew {');
  expect(start, 'lib/dev-store.ts has no `DevCrew` interface').toBeGreaterThan(-1);
  const end = src.indexOf('\n}', start);
  expect(end, 'the `DevCrew` interface is not terminated').toBeGreaterThan(start);
  return src.slice(start, end);
}

/** The field names declared on the `DevCrew` interface. */
function devCrewFields(): string[] {
  const block = devCrewInterfaceBlock();
  const names: string[] = [];
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith('*')) continue;
    if (line.startsWith('export interface') || line.startsWith('}')) continue;
    const m = /^([a-z][a-zA-Z0-9_]*)\??\s*:/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

describe('dev-store Crew — structural parity with prisma/schema.prisma', () => {
  it('the Prisma `model Crew` still declares the columns we mirror', () => {
    // A guard on the GUARD: if the real model is renamed or removed,
    // this test must notice rather than silently compare against an
    // empty list (which would pass vacuously).
    const columns = crewScalarColumns();
    expect(columns).toContain('id');
    expect(columns).toContain('cityId');
    expect(columns).toContain('name');
    expect(columns).toContain('nameBn');
    expect(columns).toContain('departmentId');
    expect(columns).toContain('createdAt');
    expect(columns).toContain('updatedAt');
  });

  it('every scalar column of `model Crew` has a field on `DevCrew`', () => {
    const columns = crewScalarColumns();
    const fields = new Set(devCrewFields());
    // The relation ids are mirrored as plain id columns, exactly as
    // the Prisma model stores them (`cityId`, `departmentId`).
    const missing = columns.filter((c) => !fields.has(c));
    expect(
      missing,
      `DevCrew is missing the Prisma Crew column(s): ${missing.join(', ')}`,
    ).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 2. Seed parity — the dev store seeds the same teams as prisma/seed.ts
// ---------------------------------------------------------------------------

interface SeedCrew {
  name: string;
  nameBn: string;
  departmentSlug: string | null;
}

/**
 * Parse `prisma/seed.ts` → `DHAKA_CREWS` out of the seed file.
 *
 * The seed is the PRODUCTION source of truth for which teams exist.
 * Reading it (rather than hard-coding the names in this test) is
 * what makes the test a PARITY check: when the seed changes, this
 * test fails until the dev store catches up.
 */
function parseSeedCrews(): SeedCrew[] {
  const src = readFileSync(SEED, 'utf8');
  const start = src.indexOf('const DHAKA_CREWS = [');
  expect(start, 'prisma/seed.ts has no `DHAKA_CREWS` array').toBeGreaterThan(-1);
  const end = src.indexOf('\n];', start);
  expect(end, 'the `DHAKA_CREWS` array is not terminated').toBeGreaterThan(start);
  const block = src
    .slice(start, end)
    .split('\n')
    // Strip the line comments FIRST. The third entry carries an
    // explanatory comment block above it, and a regex that expects
    // the fields to be adjacent would silently skip that entry —
    // which is exactly the kind of vacuous pass this test must not
    // have.
    //
    // The `/m` flag matters: without it `$` anchors to the end of
    // the WHOLE string, not the end of each line, so nothing would
    // be stripped at all. The repo's files are checked out with CRLF
    // on Windows, so the comment character also has to be matched
    // without swallowing the `\r` that terminates the line.
    .map((line) => line.replace(/\/\/.*$/m, ''))
    .join('\n');

  const crews: SeedCrew[] = [];
  const entryPattern =
    /\{\s*name:\s*'([^']+)',\s*nameBn:\s*'([^']+)',\s*departmentSlug:\s*(?:'([^']+)'|null),?\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = entryPattern.exec(block)) !== null) {
    crews.push({
      name: m[1],
      nameBn: m[2],
      departmentSlug: m[3] ?? null,
    });
  }
  return crews;
}

describe('dev-store Crew — seed parity with prisma/seed.ts', () => {
  it('the Prisma seed still declares the three DHAKA_CREWS', () => {
    // A guard on the GUARD — an empty parse would compare vacuously.
    const seeded = parseSeedCrews();
    expect(seeded.length).toBeGreaterThanOrEqual(1);
    expect(seeded.map((c) => c.name)).toEqual(
      expect.arrayContaining([
        'Mirpur Streetlight Team',
        'Mirpur Roads Team',
        'Mirpur Waste Team',
      ]),
    );
  });

  it('the dev store seeds exactly the teams prisma/seed.ts seeds', () => {
    const seedCrews = parseSeedCrews();
    const store = getStore();
    const devCrews = [...store.crews.values()];

    expect(devCrews).toHaveLength(seedCrews.length);

    const byName = new Map(devCrews.map((c) => [c.name, c]));
    for (const expected of seedCrews) {
      const actual = byName.get(expected.name);
      expect(
        actual,
        `the dev store is missing the seeded crew "${expected.name}"`,
      ).toBeDefined();
      expect(actual!.nameBn).toBe(expected.nameBn);
    }
  });

  it('each seeded crew is scoped to the same department as the Prisma seed', () => {
    const seedCrews = parseSeedCrews();
    const store = getStore();
    const departments = [...store.departments.values()];
    const deptBySlug = new Map(departments.map((d) => [d.slug, d]));

    const byName = new Map([...store.crews.values()].map((c) => [c.name, c]));
    for (const expected of seedCrews) {
      const actual = byName.get(expected.name);
      expect(actual).toBeDefined();
      if (expected.departmentSlug === null) {
        expect(actual!.departmentId).toBeNull();
        continue;
      }
      const dept = deptBySlug.get(expected.departmentSlug);
      expect(
        dept,
        `the dev store is missing the department "${expected.departmentSlug}"`,
      ).toBeDefined();
      // The Prisma column is the department's ID, not its slug.
      expect(actual!.departmentId).toBe(dept!.id);
    }
  });

  it('the seeded crew names are unique per city (the Prisma @@unique key)', () => {
    const store = getStore();
    const crews = [...store.crews.values()];
    const keys = crews.map((c) => `${c.cityId}::${c.name}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('the seeded timestamps come from the shared seed clock, not the wall clock', () => {
    // The dev store MUST stay deterministic: a `Date.now()` read
    // per row would make the crew rows — and any baseline that
    // embeds them — differ on every run.
    //
    // The check is NOT "looks like an ISO string" (that would pass
    // for a wall-clock reading too). It asserts that every crew row
    // carries the SAME instant, and that instant is the one the
    // store's OTHER seeded rows carry — the shared seed clock.
    // A per-row `Date.now()` would give each row a different
    // millisecond and fail this immediately.
    //
    // The unit harness does not pin the clock (only the Playwright
    // harness does), so the assertion compares the rows against EACH
    // OTHER rather than against a fixed epoch.
    const store = getStore();
    const crews = [...store.crews.values()];
    expect(crews.length).toBeGreaterThan(0);

    const first = crews[0];
    for (const c of crews) {
      expect(c.createdAt).toBe(first.createdAt);
      expect(c.updatedAt).toBe(first.updatedAt);
      expect(c.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    }

    // The seed clock is read ONCE for the whole store, so the crews
    // and the SLA policies (which use the same `now` variable) agree
    // to the millisecond.
    const policies = [...store.slaPolicies.values()];
    expect(policies.length).toBeGreaterThan(0);
    for (const p of policies) {
      expect(p.createdAt).toBe(first.createdAt);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Referential integrity — every id a seeded row points at is real
// ---------------------------------------------------------------------------

describe('dev-store Crew — referential integrity of the seeded rows', () => {
  it('every seeded crew points at a real city', () => {
    const store = getStore();
    for (const c of store.crews.values()) {
      expect(
        store.cities.has(c.cityId),
        `crew ${c.id} points at a city that does not exist`,
      ).toBe(true);
    }
  });

  it('every seeded crew points at a real department (or null)', () => {
    const store = getStore();
    for (const c of store.crews.values()) {
      if (c.departmentId === null) continue;
      expect(
        store.departments.has(c.departmentId),
        `crew ${c.id} points at a department that does not exist`,
      ).toBe(true);
    }
  });

  it('every seeded user with a crewId points at a real crew', () => {
    const store = getStore();
    const crewUsers = [...store.users.values()].filter((u) => u.crewId);
    // The seed binds three crew members to three teams. If the dev
    // store stopped binding them, this would silently pass with an
    // empty array — so assert the count too.
    expect(crewUsers.length).toBe(3);
    for (const u of crewUsers) {
      expect(
        store.crews.has(u.crewId!),
        `user ${u.id} points at a crew that does not exist: ${u.crewId}`,
      ).toBe(true);
    }
  });

  it('every seeded crew member is a crew-role user in the same city', () => {
    const store = getStore();
    for (const c of store.crews.values()) {
      const members = [...store.users.values()].filter((u) => u.crewId === c.id);
      expect(members.length).toBeGreaterThan(0);
      for (const m of members) {
        expect(m.role).toBe('crew');
        expect(m.cityId).toBe(c.cityId);
      }
    }
  });

  it('the seeded crew members sit in a real ward (or an explicit off-city ward)', () => {
    const store = getStore();
    for (const c of store.crews.values()) {
      for (const m of [...store.users.values()].filter((u) => u.crewId === c.id)) {
        if (m.wardId === null) continue;
        // `ward_other` is the dev store's deliberate "a ward that is
        // NOT in the seeded ward set" marker for the cross-ward
        // reject path (Jamal). Every OTHER ward id must be a real
        // ward row.
        if (m.wardId === 'ward_other') continue;
        expect(
          store.wards.has(m.wardId),
          `user ${m.id} points at a ward that does not exist: ${m.wardId}`,
        ).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 4. The `db.crew` facade
// ---------------------------------------------------------------------------

describe('dev-store db.crew facade', () => {
  it('findMany filters by city', () => {
    const rows = devDb.crew.findMany({ where: { cityId: DEV_CITY_ID } });
    expect(rows.length).toBeGreaterThan(0);
    for (const c of rows) expect(c.cityId).toBe(DEV_CITY_ID);
  });

  it('findMany returns an empty list for a city with no crews', () => {
    expect(devDb.crew.findMany({ where: { cityId: 'city_nowhere' } })).toEqual([]);
  });

  it('findUnique resolves a crew by id', () => {
    const first = devDb.crew.findMany({ where: { cityId: DEV_CITY_ID } })[0];
    const found = devDb.crew.findUnique({ where: { id: first.id } });
    expect(found?.id).toBe(first.id);
  });

  it('findUnique resolves a crew by the (cityId, name) unique key', () => {
    const first = devDb.crew.findMany({ where: { cityId: DEV_CITY_ID } })[0];
    const found = devDb.crew.findUnique({
      where: { cityId: DEV_CITY_ID, name: first.name },
    });
    expect(found?.id).toBe(first.id);
  });

  it('members() resolves the crew members through User.crewId', () => {
    const streetlight = devDb.crew.findUnique({
      where: { cityId: DEV_CITY_ID, name: 'Mirpur Streetlight Team' },
    });
    expect(streetlight).not.toBeNull();
    const members = devDb.crew.members({ where: { id: streetlight!.id } });
    expect(members.map((m) => m.id)).toEqual(['user_crew_rashid']);
  });

  it('create / update / delete round-trip', () => {
    const created = devDb.crew.create({
      data: {
        cityId: DEV_CITY_ID,
        name: 'Test Team',
        nameBn: 'টেস্ট দল',
        departmentId: null,
      },
    });
    expect(created.id).toMatch(/^crew_/);
    expect(created.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    const updated = devDb.crew.update({
      where: { id: created.id },
      data: { name: 'Renamed Team' },
    });
    expect(updated.name).toBe('Renamed Team');
    // `updatedAt` is a version marker: it must move strictly forward.
    expect(Date.parse(updated.updatedAt)).toBeGreaterThan(
      Date.parse(updated.createdAt),
    );

    devDb.crew.delete({ where: { id: created.id } });
    expect(devDb.crew.findUnique({ where: { id: created.id } })).toBeNull();
  });
});
