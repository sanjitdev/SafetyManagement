/**
 * GET /api/v1/dispatcher/dedup-flags
 *
 * DISP-006 (Intent 003, Unit 004): the dispatcher's review queue
 * for citizen-declined dedup candidates.
 *
 * Returns the pending `DedupFlag` rows in the dispatcher's
 * scope (city + ward + department), oldest first. Each row
 * includes BOTH the citizen's new ticket and the existing
 * ticket it was near, plus the citizen's optional reason text.
 *
 * Out-of-scope flag id is impossible at this level (the route
 * returns the list filtered to the dispatcher's scope); the
 * per-flag endpoints return 404 for out-of-scope ids.
 *
 * Backend-agnostic: works on Prisma or the in-memory dev store.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db, getActiveSession } from '@/lib/db-switch';
import { ApiError, isWithinScope, requireRole } from '@/lib/auth/guards';
import { serializeTicketForRole } from '@/lib/serializers/ticket';
import { paginateByKeyCursor } from '@/lib/platform/cursor';

const QuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).optional(),
});

export async function GET(req: NextRequest) {
  const session = await getActiveSession();
  try {
    requireRole(session, 'dispatcher');
  } catch (e) {
    if (e instanceof ApiError) {
      return NextResponse.json({ error: e.code }, { status: e.status });
    }
    return NextResponse.json({ error: 'not_authenticated' }, { status: 401 });
  }

  const parsed = QuerySchema.safeParse({
    limit: req.nextUrl.searchParams.get('limit') ?? undefined,
    cursor: req.nextUrl.searchParams.get('cursor') ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_query', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { limit, cursor } = parsed.data;

  // Pull all pending flags in the dispatcher's city, then
  // filter by ward in code (the dev store's findMany surface
  // does not yet expose a wardId clause). Department filter:
  // a flag's `departmentId` is denormalised from the
  // category-of-the-flagged-ticket. A category with no department
  // (e.g. "Other") produces a flag that is NOT department-scoped,
  // so it stays visible to every dispatcher in the ward — the same
  // rule `requireScope` applies (lib/auth/guards.ts).
  const candidates = await db.dedupFlag.findMany({
    where: { cityId: session!.cityId, status: 'pending' },
    orderBy: { flaggedAt: 'asc' },
  });
  const scoped = candidates.filter((f) =>
    isWithinScope(session!, f.wardId, f.departmentId),
  );
  const { items: paged, nextCursor } = paginateByKeyCursor({
    rows: scoped,
    cursor,
    limit,
    direction: 'asc',
    getTs: (f) => f.flaggedAt,
    getId: (f) => f.id,
  });

  const ticketIds = [
    ...new Set(paged.flatMap((f) => [f.ticketId, f.originalTicketId])),
  ];
  const withTrails = await db.ticket.findManyWithTrails(ticketIds);
  const withTrailById = new Map(withTrails.map((wt) => [wt.id, wt]));

  const flags = paged.map((f) => {
    const ticketWithTrail = withTrailById.get(f.ticketId);
    const originalWithTrail = withTrailById.get(f.originalTicketId);
    return {
      id: f.id,
      cityId: f.cityId,
      wardId: f.wardId,
      departmentId: f.departmentId,
      citizenReason: f.citizenReason,
      flaggedAt: f.flaggedAt,
      status: f.status,
      ticket: ticketWithTrail
        ? serializeTicketForRole(
            ticketWithTrail,
            ticketWithTrail.trail,
            session!.role,
            'bn',
          )
        : null,
      originalTicket: originalWithTrail
        ? serializeTicketForRole(
            originalWithTrail,
            originalWithTrail.trail,
            session!.role,
            'bn',
          )
        : null,
    };
  });

  return NextResponse.json({ flags, nextCursor });
}
