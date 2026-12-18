/**
 * Unit tests for the in-memory dev store (lib/dev-store.ts).
 *
 * Validates the shim's behaviour against the spec's invariants:
 *   - ticket.create returns a non-null id + ISO timestamps
 *   - ticket.findMany filter clauses (cityId, categoryId, status IN, reporterId)
 *   - getTicketWithTrail returns the trail sorted by timestamp asc
 *   - the store survives a global reset between runs (HMR-safe)
 *
 * These tests run against the real in-memory store, not against a mock —
 * the dev store is pure JS and has no I/O, so it is safe to run in vitest.
 */

import { describe, expect, it, beforeEach } from 'vitest';
import {
  devDb,
  getStore,
  resetStore,
  DEV_CITIZEN_ID,
  DEV_CITY_ID,
  DEV_WARD_ID,
  getTicketWithTrail,
} from '@/lib/dev-store';

beforeEach(() => {
  resetStore();
});

describe('dev-store ticket CRUD', () => {
  it('creates a ticket with generated id and ISO timestamps', () => {
    const t = devDb.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_streetlight',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    expect(t.id).toMatch(/^tkt_/);
    expect(t.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(t.updatedAt).toBe(t.createdAt);
    expect(t.resolvedAt).toBeNull();
  });

  it('findMany filters by cityId, categoryId, reporterId', () => {
    devDb.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_pothole',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    devDb.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_other',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    const results = devDb.ticket.findMany({
      where: {
        cityId: DEV_CITY_ID,
        categoryId: 'cat_pothole',
        reporterId: DEV_CITIZEN_ID,
      },
    });
    // The dev-store seed has `cat_pothole` tickets for
    // `DEV_CITIZEN_ID`; this test creates one more,
    // so the filter matches both.
    expect(results.length).toBeGreaterThanOrEqual(1);
    expect(results[0].categoryId).toBe('cat_pothole');
  });

  it('findMany with status { in: [...] } filters by open statuses', () => {
    devDb.ticket.create({
      data: {
        cityId: 'city_test_other',
        wardId: 'ward_test_other',
        categoryId: 'cat_pothole',
        reporterId: 'user_test_reporter',
        status: 'submitted',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    devDb.ticket.create({
      data: {
        cityId: 'city_test_other',
        wardId: 'ward_test_other',
        categoryId: 'cat_pothole',
        reporterId: 'user_test_reporter',
        status: 'resolved',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    const open = devDb.ticket.findMany({
      where: {
        cityId: 'city_test_other',
        categoryId: 'cat_pothole',
        status: { in: ['submitted', 'routed', 'in_progress'] },
      },
    });
    expect(open).toHaveLength(1);
    expect(open[0].status).toBe('submitted');
  });

  it('update mutates the stored ticket and bumps updatedAt', async () => {
    const t = devDb.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_streetlight',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    await new Promise((r) => setTimeout(r, 5));
    const next = devDb.ticket.update({
      where: { id: t.id },
      data: { status: 'routed' },
    });
    expect(next.status).toBe('routed');
    expect(next.createdAt).toBe(t.createdAt);
    expect(next.updatedAt > t.updatedAt).toBe(true);
  });
});

describe('dev-store getTicketWithTrail', () => {
  it('returns the ticket with its trail sorted by timestamp asc', async () => {
    const t = devDb.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_streetlight',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.789,
        locationLng: 90.4075,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        assignedCrewId: null,
        internalNote: null,
      },
    });
    devDb.trail.create({
      data: { ticketId: t.id, toStatus: 'submitted', actorId: DEV_CITIZEN_ID, note: null },
    });
    await new Promise((r) => setTimeout(r, 5));
    devDb.trail.create({
      data: { ticketId: t.id, toStatus: 'routed', actorId: 'disp1', note: null },
    });
    await new Promise((r) => setTimeout(r, 5));
    devDb.trail.create({
      data: { ticketId: t.id, toStatus: 'in_progress', actorId: 'crew1', note: null },
    });

    const withTrail = getTicketWithTrail(t.id);
    expect(withTrail).not.toBeNull();
    expect(withTrail!.trail).toHaveLength(3);
    expect(withTrail!.trail[0].toStatus).toBe('submitted');
    expect(withTrail!.trail[1].toStatus).toBe('routed');
    expect(withTrail!.trail[2].toStatus).toBe('in_progress');
  });

  it('returns null for an unknown ticket id', () => {
    expect(getTicketWithTrail('tkt_unknown')).toBeNull();
  });
});

/**
 * BUG-5 (finalize.md §6) — the dev store's `ticket.findMany`
 * advertised `skip` in its argument allowlist but only honoured
 * `take`. A caller paging with `{ skip: 10 }` got the FIRST page
 * again — silently, with no error and no warning.
 *
 * WHY THE FIXTURE PLANTS ROWS DIRECTLY
 * ------------------------------------
 * `ticket.create` stamps `createdAt` with the PINNED clock, so every
 * row created inside one test would share a timestamp and the
 * `orderBy: { createdAt }` sort would be a tie — an arbitrary order
 * that makes "the second page" unknowable. Planting rows straight
 * into the store's map with explicit `createdAt` values gives the
 * test a total, clock-independent order, which is what makes the
 * assertion below a real assertion rather than a coincidence.
 */
describe('dev-store ticket.findMany pagination', () => {
  const PAGED_CITY_ID = 'city_pagination_probe';

  /**
   * Plant `count` tickets whose `createdAt` increases by one minute
   * each, so row N is strictly older than row N-1. The returned ids
   * are in creation order, i.e. ASC by `createdAt`.
   */
  function plantPagedTickets(count: number): string[] {
    const ids: string[] = [];
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < count; i++) {
      const id = `tkt_paged_${i}`;
      const createdAt = new Date(base + i * 60_000).toISOString();
      getStore().tickets.set(id, {
        id,
        cityId: PAGED_CITY_ID,
        wardId: 'ward_pagination_probe',
        categoryId: 'cat_pothole',
        reporterId: 'user_pagination_probe',
        assignedCrewId: null,
        status: 'submitted',
        locationLng: 90.4075,
        locationLat: 23.789,
        locationLabel: 'Mirpur',
        locationLabelBn: 'মিরপুর',
        note: null,
        internalNote: null,
        duplicateOfId: null,
        closeReason: null,
        createdAt,
        updatedAt: createdAt,
        resolvedAt: null,
      });
      ids.push(id);
    }
    return ids;
  }

  const pagedWhere = { cityId: PAGED_CITY_ID } as const;

  it('skip omits the first N matching rows and returns the rest', () => {
    const ids = plantPagedTickets(5);

    const page = devDb.ticket.findMany({
      where: pagedWhere,
      orderBy: { createdAt: 'asc' },
      skip: 2,
    });

    // Rows 0 and 1 are skipped; rows 2, 3 and 4 remain.
    expect(page.map((t) => t.id)).toEqual([ids[2], ids[3], ids[4]]);
  });

  it('skip and take compose as OFFSET then LIMIT, like Prisma', () => {
    const ids = plantPagedTickets(5);

    const page = devDb.ticket.findMany({
      where: pagedWhere,
      orderBy: { createdAt: 'asc' },
      skip: 1,
      take: 2,
    });

    // Prisma's `skip` + `take` are SQL OFFSET + LIMIT: skip row 0,
    // then take the next two. It is NOT "take two, then drop one".
    expect(page.map((t) => t.id)).toEqual([ids[1], ids[2]]);
  });

  it('skip past the end of the result set returns an empty page', () => {
    plantPagedTickets(3);

    const page = devDb.ticket.findMany({
      where: pagedWhere,
      orderBy: { createdAt: 'asc' },
      skip: 99,
    });

    expect(page).toEqual([]);
  });

  it('skip: 0 is the same as no skip at all', () => {
    const ids = plantPagedTickets(3);

    const page = devDb.ticket.findMany({
      where: pagedWhere,
      orderBy: { createdAt: 'asc' },
      skip: 0,
    });

    expect(page.map((t) => t.id)).toEqual(ids);
  });

  it('skip is applied AFTER the filter, not before it', () => {
    const ids = plantPagedTickets(3);
    // A row from another city that sorts between the planted rows.
    // If `skip` were applied before the filter, it would consume
    // this row's slot and the result would differ.
    const createdAt = new Date(
      Date.parse('2026-01-01T00:00:00.000Z') + 30_000,
    ).toISOString();
    getStore().tickets.set('tkt_other_city', {
      id: 'tkt_other_city',
      cityId: 'city_somewhere_else',
      wardId: 'ward_pagination_probe',
      categoryId: 'cat_pothole',
      reporterId: 'user_pagination_probe',
      assignedCrewId: null,
      status: 'submitted',
      locationLng: 90.4075,
      locationLat: 23.789,
      locationLabel: 'Mirpur',
      locationLabelBn: 'মিরপুর',
      note: null,
      internalNote: null,
      duplicateOfId: null,
      closeReason: null,
      createdAt,
      updatedAt: createdAt,
      resolvedAt: null,
    });

    const page = devDb.ticket.findMany({
      where: pagedWhere,
      orderBy: { createdAt: 'asc' },
      skip: 1,
    });

    expect(page.map((t) => t.id)).toEqual([ids[1], ids[2]]);
  });
});