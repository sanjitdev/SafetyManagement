/**
 * GET /api/v1/activity — city activity feed (citizen-facing).
 *
 * Per UX spec 1.6-home-city-activity (1.13 city-activity-feed):
 *   - 20 most recent tickets in the citizen's city
 *   - Optional status filter
 *   - Order: createdAt DESC
 *   - Polling interval: 10–30s (caller responsibility)
 *
 * For v1 we do not paginate. The 20-item cap is hardcoded; the
 * side-panel UI scrolls inside its region. v1.1 may add cursor-based
 * pagination.
 *
 * Auth required: citizen session. Internal fields are stripped by the
 * serializer.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db, getActiveSession } from '@/lib/db-switch';
import { serializeTicketForRole } from '@/lib/serializers/ticket';
import { buildActorRoleMap } from '@/lib/identity/actor-role-map';
import { paginateByKeyCursor } from '@/lib/platform/cursor';

const ActivityInput = z.object({
  status: z
    .enum(['submitted', 'routed', 'in_progress', 'resolved', 'closed', 'cancelled'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  cursor: z.string().min(1).optional(),
});

export async function GET(req: NextRequest) {
  const session = await getActiveSession();
  if (!session) {
    return NextResponse.json({ error: 'not_authenticated' }, { status: 401 });
  }
  // Authenticated any-role feed: citizens see the anonymised view,
  // dispatchers/crew/admins see the same city-scoped stream with
  // real actor ids (the serializer is role-aware, see
  // lib/serializers/ticket.ts). The query is always city-scoped via
  // session.cityId so a non-citizen role can never see another
  // city's tickets.

  const url = new URL(req.url);
  const parsed = ActivityInput.safeParse({
    status: url.searchParams.get('status') ?? undefined,
    limit: url.searchParams.get('limit') ?? undefined,
    cursor: url.searchParams.get('cursor') ?? undefined,
  });
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'invalid_input', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const { status, limit, cursor } = parsed.data;

  const tickets = await db.ticket.findMany({
    where: {
      cityId: session.cityId,
      ...(status ? { status: { in: [status] } } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });

  const { items: paged, nextCursor } = paginateByKeyCursor({
    rows: tickets,
    cursor,
    limit,
    direction: 'desc',
    getTs: (t) => t.createdAt,
    getId: (t) => t.id,
  });

  const withTrails = await db.ticket.findManyWithTrails(paged.map((t) => t.id));
  const withTrailById = new Map(withTrails.map((wt) => [wt.id, wt]));
  const allActorIds = withTrails.flatMap((wt) => wt.trail.map((e) => e.actorId));
  const actorRoles =
    allActorIds.length > 0 ? await buildActorRoleMap(allActorIds) : {};

  const out = paged.map((t) => {
    const withTrail = withTrailById.get(t.id);
    if (!withTrail) {
      return serializeTicketForRole(t as never, [], session.role, 'bn');
    }
    return serializeTicketForRole(
      withTrail,
      withTrail.trail,
      session.role,
      'bn',
      actorRoles,
    );
  });
  return NextResponse.json({ tickets: out, nextCursor });
}