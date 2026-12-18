/**
 * Unit tests for finalize.md §4 backend richness items:
 *   1. Ticket lifecycle timestamps (routedAt, firstResponseAt, assignedAt, startedAt)
 *   2. Shared scope predicate (isWithinScope / isDepartmentWithinScope)
 *   3. Batched category lookup & db.ticket.findManyWithTrails
 *   4. Optional cursor pagination across list routes
 *   5. Dev-store User provisioning columns, PushSubscription reset, & photo tiebreak
 */

import { describe, expect, it, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  resetStore,
  devDb,
  DEV_CITY_ID,
  DEV_WARD_ID,
  DEV_CITIZEN_ID,
  DEV_DISPATCHER_ID,
  DEV_CREW_ID,
} from '@/lib/dev-store';
import { db } from '@/lib/db-switch';
import { transitionTicket } from '@/lib/platform/transitions';
import { assignCrew } from '@/lib/dispatcher/assign-crew';
import { setPriority } from '@/lib/dispatcher/set-priority';
import { serializeTicketForRole } from '@/lib/serializers/ticket';
import {
  isWithinScope,
  isDepartmentWithinScope,
} from '@/lib/auth/guards';
import { subscribeUser, fanOutForTicket } from '@/lib/platform/push';
import type { SessionContext } from '@/lib/auth/session';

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

const { GET: getQueue } = await import('@/app/api/v1/dispatcher/queue/route');
const { GET: getCrewTickets } = await import('@/app/api/v1/crew/tickets/route');
const { GET: getMapTickets } = await import('@/app/api/v1/dispatcher/map/tickets/route');
const { GET: getMonitor } = await import('@/app/api/v1/dispatcher/monitor/route');
const { GET: getDedupFlags } = await import('@/app/api/v1/dispatcher/dedup-flags/route');
const { GET: getActivity } = await import('@/app/api/v1/activity/route');

function mkSession(overrides: Partial<SessionContext> = {}): SessionContext {
  return {
    sessionId: 'sess_test',
    userId: DEV_DISPATCHER_ID,
    cityId: DEV_CITY_ID,
    wardId: DEV_WARD_ID,
    departmentId: 'dept_streetlight',
    role: 'dispatcher',
    ...overrides,
  };
}

async function loginAs(role: 'citizen' | 'dispatcher' | 'crew' | 'admin') {
  const { devMintSession } = await import('@/lib/dev-session');
  const { cookieValue } = await devMintSession(role);
  cookieJar.set('cityfix_session', cookieValue);
}

beforeEach(() => {
  process.env.CITYFIX_DEV_STORE = '1';
  resetStore();
  cookieJar.clear();
});

describe('Ticket lifecycle timestamps', () => {
  it('stamps routedAt, firstResponseAt, assignedAt, and startedAt on transitions & assignment', async () => {
    const created = await db.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_streetlight',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.81,
        locationLng: 90.36,
      },
    });
    expect(created.routedAt).toBeNull();
    expect(created.firstResponseAt).toBeNull();
    expect(created.assignedAt).toBeNull();
    expect(created.startedAt).toBeNull();

    const session = mkSession();
    await setPriority(created.id, { priority: 'high' }, session);
    const afterPriority = await db.ticket.findUnique({ where: { id: created.id } });
    expect(afterPriority?.firstResponseAt).toBeTruthy();
    expect(afterPriority?.routedAt).toBeNull();

    await transitionTicket({
      ticketId: created.id,
      toStatus: 'routed',
      actorId: DEV_DISPATCHER_ID,
    });
    const afterRoute = await db.ticket.findUnique({ where: { id: created.id } });
    expect(afterRoute?.routedAt).toBeTruthy();
    expect(afterRoute?.firstResponseAt).toBe(afterPriority?.firstResponseAt);

    await assignCrew(created.id, { assignedCrewId: DEV_CREW_ID }, session);
    const afterAssign = await db.ticket.findUnique({ where: { id: created.id } });
    expect(afterAssign?.assignedAt).toBeTruthy();

    await transitionTicket({
      ticketId: created.id,
      toStatus: 'in_progress',
      actorId: DEV_CREW_ID,
    });
    const afterStart = await db.ticket.findUnique({ where: { id: created.id } });
    expect(afterStart?.startedAt).toBeTruthy();

    const citizenView = serializeTicketForRole(afterStart as never, [], 'citizen', 'bn');
    expect(citizenView.routedAt).toBeNull();
    expect(citizenView.firstResponseAt).toBeNull();
    expect(citizenView.assignedAt).toBeNull();
    expect(citizenView.startedAt).toBeNull();

    const staffView = serializeTicketForRole(afterStart as never, [], 'dispatcher', 'bn');
    expect(staffView.routedAt).toBe(afterRoute?.routedAt);
    expect(staffView.firstResponseAt).toBe(afterPriority?.firstResponseAt);
    expect(staffView.assignedAt).toBe(afterAssign?.assignedAt);
    expect(staffView.startedAt).toBe(afterStart?.startedAt);
  });
});

describe('Shared scope predicate (isWithinScope)', () => {
  it('enforces ward + department rules uniformly across roles', () => {
    const disp = mkSession();
    expect(isWithinScope(disp, DEV_WARD_ID, 'dept_streetlight')).toBe(true);
    expect(isWithinScope(disp, DEV_WARD_ID, null)).toBe(true);
    expect(isWithinScope(disp, DEV_WARD_ID, 'dept_roads')).toBe(false);
    expect(isWithinScope(disp, 'ward_other', 'dept_streetlight')).toBe(false);

    const cityWideDisp = mkSession({ wardId: null, departmentId: null });
    expect(isWithinScope(cityWideDisp, 'ward_other', 'dept_roads')).toBe(true);

    expect(isWithinScope(mkSession({ role: 'admin', wardId: null, departmentId: null }), 'ward_other', 'dept_roads')).toBe(true);
    expect(isWithinScope(mkSession({ role: 'citizen' }), DEV_WARD_ID, null)).toBe(false);
    expect(isDepartmentWithinScope(null, 'dept_roads')).toBe(true);
    expect(isDepartmentWithinScope('dept_roads', null)).toBe(true);
  });
});

describe('Batched category & trail queries', () => {
  it('batches db.category.findMany by id list and db.ticket.findManyWithTrails in order', async () => {
    const cats = await db.category.findMany({
      where: { id: { in: ['cat_streetlight', 'cat_pothole'] } },
    });
    expect(cats.map((c) => c.id).sort()).toEqual(['cat_pothole', 'cat_streetlight']);

    const seeded = await db.ticket.findMany({
      where: { cityId: DEV_CITY_ID },
      orderBy: { createdAt: 'desc' },
    });
    const ids = seeded.slice(0, 3).map((t) => t.id);
    const hydrated = await db.ticket.findManyWithTrails(ids);
    expect(hydrated.map((t) => t.id)).toEqual(ids);
    for (const row of hydrated) {
      expect(row.trail.length).toBeGreaterThan(0);
      expect(row.categoryName).toBeTruthy();
      expect(row.wardName).toBeTruthy();
    }
  });
});

describe('Optional cursor pagination on list routes', () => {
  it('pages /api/v1/activity cleanly without gaps or duplicates', async () => {
    await loginAs('citizen');
    const r1 = await getActivity(
      new NextRequest('http://localhost:3000/api/v1/activity?limit=2'),
    );
    expect(r1.status).toBe(200);
    const b1 = (await r1.json()) as { tickets: Array<{ id: string }>; nextCursor: string | null };
    expect(b1.tickets).toHaveLength(2);
    expect(b1.nextCursor).toBeTruthy();

    const r2 = await getActivity(
      new NextRequest(`http://localhost:3000/api/v1/activity?limit=2&cursor=${b1.nextCursor}`),
    );
    expect(r2.status).toBe(200);
    const b2 = (await r2.json()) as { tickets: Array<{ id: string }>; nextCursor: string | null };
    expect(b2.tickets.length).toBeGreaterThan(0);
    const overlap = b2.tickets.filter((t) => b1.tickets.some((x) => x.id === t.id));
    expect(overlap).toHaveLength(0);

    // Malformed cursor falls back to page 1.
    const rBad = await getActivity(
      new NextRequest('http://localhost:3000/api/v1/activity?limit=2&cursor=not_valid'),
    );
    const bBad = (await rBad.json()) as { tickets: Array<{ id: string }> };
    expect(bBad.tickets.map((t) => t.id)).toEqual(b1.tickets.map((t) => t.id));
  });

  it('pages dispatcher queue, map pins, monitor, dedup-flags, and crew tickets', async () => {
    // Seed extra streetlight tickets so queue, map, and monitor have >= 2 rows
    // (Rashid already holds seeded assignments up to the 5-ticket capacity).
    for (let i = 0; i < 2; i++) {
      const t = await db.ticket.create({
        data: {
          cityId: DEV_CITY_ID,
          wardId: DEV_WARD_ID,
          categoryId: 'cat_streetlight',
          reporterId: DEV_CITIZEN_ID,
          status: 'submitted',
          locationLat: 23.81 + i * 0.001,
          locationLng: 90.36 + i * 0.001,
        },
      });
      await transitionTicket({
        ticketId: t.id,
        toStatus: 'routed',
        actorId: DEV_DISPATCHER_ID,
      });
    }

    await loginAs('dispatcher');
    const q1 = await (await getQueue(new NextRequest('http://localhost:3000/api/v1/dispatcher/queue?limit=1'))).json() as {
      tickets: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(q1.tickets).toHaveLength(1);
    expect(q1.nextCursor).toBeTruthy();
    const q2 = await (await getQueue(new NextRequest(`http://localhost:3000/api/v1/dispatcher/queue?limit=1&cursor=${q1.nextCursor}`))).json() as {
      tickets: Array<{ id: string }>;
    };
    expect(q2.tickets).toHaveLength(1);
    expect(q2.tickets[0].id).not.toBe(q1.tickets[0].id);

    const m1 = await (await getMapTickets(new NextRequest('http://localhost:3000/api/v1/dispatcher/map/tickets?limit=1'))).json() as {
      pins: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(m1.pins).toHaveLength(1);
    expect(m1.nextCursor).toBeTruthy();
    const m2 = await (await getMapTickets(new NextRequest(`http://localhost:3000/api/v1/dispatcher/map/tickets?limit=1&cursor=${m1.nextCursor}`))).json() as {
      pins: Array<{ id: string }>;
    };
    expect(m2.pins[0].id).not.toBe(m1.pins[0].id);

    const mon1 = await (await getMonitor(new NextRequest('http://localhost:3000/api/v1/dispatcher/monitor?limit=1'))).json() as {
      rows: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(mon1.rows).toHaveLength(1);
    expect(mon1.nextCursor).toBeTruthy();
    const mon2 = await (await getMonitor(new NextRequest(`http://localhost:3000/api/v1/dispatcher/monitor?limit=1&cursor=${mon1.nextCursor}`))).json() as {
      rows: Array<{ id: string }>;
    };
    expect(mon2.rows[0].id).not.toBe(mon1.rows[0].id);

    devDb.dedupFlag.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        departmentId: null,
        ticketId: 'ticket_seed_submitted_1',
        originalTicketId: 'ticket_seed_routed_1',
        citizenReason: 'r1',
      },
    });
    devDb.dedupFlag.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        departmentId: null,
        ticketId: 'ticket_seed_submitted_1',
        originalTicketId: 'ticket_seed_routed_1',
        citizenReason: 'r2',
      },
    });
    const d1 = await (await getDedupFlags(new NextRequest('http://localhost:3000/api/v1/dispatcher/dedup-flags?limit=1'))).json() as {
      flags: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(d1.flags).toHaveLength(1);
    expect(d1.nextCursor).toBeTruthy();
    const d2 = await (await getDedupFlags(new NextRequest(`http://localhost:3000/api/v1/dispatcher/dedup-flags?limit=1&cursor=${d1.nextCursor}`))).json() as {
      flags: Array<{ id: string }>;
    };
    expect(d2.flags[0].id).not.toBe(d1.flags[0].id);

    await loginAs('crew');
    const c1 = await (await getCrewTickets(new NextRequest('http://localhost:3000/api/v1/crew/tickets?limit=1'))).json() as {
      tickets: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(c1.tickets).toHaveLength(1);
    expect(c1.nextCursor).toBeTruthy();
    const c2 = await (await getCrewTickets(new NextRequest(`http://localhost:3000/api/v1/crew/tickets?limit=1&cursor=${c1.nextCursor}`))).json() as {
      tickets: Array<{ id: string }>;
    };
    expect(c2.tickets[0].id).not.toBe(c1.tickets[0].id);
  });
});

describe('Dev-store User, PushSubscription, & ticketPhoto parity', () => {
  it('seeds User provisioning fields and resets PushSubscription via resetStore()', async () => {
    const u = devDb.user.findUnique({ where: { id: DEV_CITIZEN_ID } });
    expect(u?.status).toBe('active');
    expect(u?.nameBn).toBeTruthy();
    expect(u?.createdAt).toBeTruthy();
    expect(u?.updatedAt).toBeTruthy();

    const t = await db.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_streetlight',
        reporterId: DEV_CITIZEN_ID,
        status: 'submitted',
        locationLat: 23.81,
        locationLng: 90.36,
      },
    });
    await subscribeUser({
      userId: DEV_CITIZEN_ID,
      endpoint: 'https://push.example/sub/1',
      p256dh: 'k1',
      auth: 'a1',
    });
    expect(await fanOutForTicket(t.id)).toHaveLength(1);

    resetStore();
    expect(await fanOutForTicket(t.id)).toHaveLength(0);
  });

  it('orders ticketPhotos deterministically when two photos share uploadedAt and avoids in-place mutation', () => {
    const t = devDb.ticket.create({
      data: {
        cityId: DEV_CITY_ID,
        wardId: DEV_WARD_ID,
        categoryId: 'cat_streetlight',
        reporterId: DEV_CITIZEN_ID,
        assignedCrewId: null,
        internalNote: null,
        status: 'submitted',
        locationLat: 23.81,
        locationLng: 90.36,
        locationLabel: null,
        locationLabelBn: null,
        note: null,
      },
    });
    const ts = '2026-12-18T12:00:00.000Z';
    const snapshotBefore = devDb.ticketPhoto.findManyForTicket({ ticketId: t.id });
    const p1 = devDb.ticketPhoto.create({
      data: { ticketId: t.id, url: 'https://img/1.jpg', uploadedByRole: 'citizen', uploadedAt: ts },
    });
    const p2 = devDb.ticketPhoto.create({
      data: { ticketId: t.id, url: 'https://img/2.jpg', uploadedByRole: 'citizen', uploadedAt: ts },
    });
    expect(snapshotBefore).toHaveLength(0);
    const ordered = devDb.ticketPhoto.findManyForTicket({ ticketId: t.id });
    expect(ordered).toHaveLength(2);
    const expectedIds = [p1.id, p2.id].sort();
    expect(ordered.map((p) => p.id)).toEqual(expectedIds);
  });
});
