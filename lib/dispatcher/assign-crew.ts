/**
 * Dispatcher service: assign or unassign a crew member on a ticket.
 *
 * Bolt 007-002 (Intent 007 — Citizen Resolution Visibility):
 * the dispatcher crew picker.
 *
 * The endpoint is the load-bearing trust boundary — the picker
 * UI is a hint, not the source of truth. The service:
 *
 *   1. Loads the ticket with `getTicketWithTrail(id)`. Out-of-
 *      scope → returns `null` (the route maps to 404).
 *   2. Verifies the same-city + scope (wardId + departmentId)
 *      against the dispatcher's session. Throws `ApiError` on
 *      failure; the route catches.
 *   3. If `assignedCrewId` is non-null:
 *      a. Loads the user with `db.user.findUnique`. Returns
 *         `not_found` (route → 404) if the user does not exist.
 *      b. Verifies `user.role === 'crew'`. Returns `forbidden_role`
 *         (route → 403) otherwise — a dispatcher can't promote
 *         a citizen to crew via this endpoint.
 *      c. Verifies `user.wardId === ticket.wardId`. Returns
 *         `cross_ward_access_denied` (route → 403) otherwise —
 *         this is the load-bearing ward-scope check the unit
 *         tests pin.
 *   4. No-ops (returns the unchanged ticket) when the requested
 *      `assignedCrewId` matches the current value. This keeps
 *      the audit log noise-free and matches the same-ward /
 *      same-category / same-internalNote no-op pattern in the
 *      existing PATCH route.
 *   5. Writes the ticket update via `db.ticket.updateWhere`, a
 *      compare-and-swap on the version the caller read. A count of
 *      zero means another writer moved the ticket first, and the
 *      function throws `ConcurrentWriteError` (route → 409).
 *   6. Writes one `AuditEntry`:
 *        - action `ticket.assign_crew` when assigning.
 *        - action `ticket.unassign_crew` when clearing.
 *      `beforeValue` / `afterValue` carry the full
 *      `{ assignedCrewId: prev | next }` shape.
 *   7. Returns the refreshed ticket via `getTicketWithTrail`.
 *
 * The function throws `ApiError` on every documented failure
 * (matches the established pattern in
 * `app/api/v1/dispatcher/tickets/[id]/route.ts`). The
 * `Result<T, E>` shape mentioned in `team.md` is unwritten at
 * this layer; the route catches and serialises.
 *
 * Backend-agnostic: works on Prisma or the in-memory dev store.
 */

import { db, getTicketWithTrail } from '@/lib/db-switch';
import { ApiError, requireSameCity, requireScope } from '@/lib/auth/guards';
import { writeAudit } from '@/lib/platform/audit';
import { ConcurrentWriteError } from '@/lib/platform/concurrency';
import { checkCrewCapacity } from '@/lib/dispatcher/crew-capacity';
import type { DevTicketWithTrail } from '@/lib/dev-store';
import type { SessionContext } from '@/lib/auth/session';

export interface AssignCrewInput {
  /** The crew user's id, or `null` to clear the assignment. */
  assignedCrewId: string | null;
}

export interface AssignCrewResult {
  ticket: DevTicketWithTrail;
  /** `true` when the write actually changed `assignedCrewId`. */
  changed: boolean;
  /** The audit action that was written, or `null` on a no-op. */
  auditAction: 'ticket.assign_crew' | 'ticket.unassign_crew' | null;
}

export async function assignCrew(
  ticketId: string,
  input: AssignCrewInput,
  session: SessionContext,
): Promise<AssignCrewResult> {
  const ticket = await getTicketWithTrail(ticketId);
  if (!ticket) {
    throw new ApiError(404, 'not_found');
  }

  // Same-city + scope guard. These mirror the existing PATCH
  // route's `loadInScope`; the route catches and returns 404 on
  // any of these throws (so an out-of-scope ticket is
  // indistinguishable from a missing one).
  try {
    requireSameCity(session, ticket.cityId);
  } catch (e) {
    if (e instanceof ApiError) {
      throw new ApiError(404, 'not_found');
    }
    throw e;
  }
  try {
    requireScope(session, ticket.wardId, ticket.departmentId);
  } catch (e) {
    if (e instanceof ApiError) {
      throw new ApiError(404, 'not_found');
    }
    throw e;
  }

  const prev = ticket.assignedCrewId;
  const next = input.assignedCrewId;

  // No-op: same value as before. Returns the ticket without an
  // audit row so a Save click that didn't change anything
  // doesn't pollute the audit log.
  if (prev === next) {
    return { ticket, changed: false, auditAction: null };
  }

  // Cross-ward / cross-department / non-crew checks. Only when
  // assigning; clearing (next === null) is always allowed.
  if (next !== null) {
    const crew = await db.user.findUnique({ where: { id: next } });
    if (!crew) {
      throw new ApiError(404, 'not_found');
    }
    if (crew.role !== 'crew') {
      throw new ApiError(403, 'forbidden_role');
    }
    if (crew.wardId !== ticket.wardId) {
      // The load-bearing ward-scope check. A dispatcher cannot
      // assign a crew member from a different ward via this
      // endpoint, even with a valid session.
      throw new ApiError(403, 'cross_ward_access_denied');
    }
    // The load-bearing department-scope check.
    //
    // A crew member's department decides which tickets they can
    // see: `GET /api/v1/crew/tickets` filters on the TICKET's
    // category department matching the CREW MEMBER's department. So
    // assigning a streetlight ticket to a roads-drainage crew member
    // produces a ticket that vanishes from that member's list — the
    // dispatcher believes the work is assigned, and nobody can see
    // it. The picker used to offer every crew in the ward regardless
    // of department, so this was reachable through the UI.
    //
    // The ticket's department is derived from its CATEGORY
    // (`Category.departmentId`). A category with no department (e.g.
    // "Other") is not department-scoped, so any crew in the ward may
    // take it — mirror that rule here.
    const ticketCategory = await db.category.findUnique({
      where: { id: ticket.categoryId },
    });
    const ticketDepartment = ticketCategory?.departmentId ?? null;
    if (
      ticketDepartment &&
      crew.departmentId &&
      crew.departmentId !== ticketDepartment
    ) {
      throw new ApiError(403, 'cross_department_access_denied');
    }

    // Capacity.
    //
    // The UX spec (`design-artifacts/C-UX-Scenarios/02-habib-the-
    // handler/2.4-assign-to-crew/2.4-assign-to-crew.md`) designs a
    // load limit that was never implemented: the crew card shows
    // "current load", badged red past 5, and the submit flow returns
    // 409 when "crew just took another job". This is that rule.
    //
    // The ticket being assigned is EXCLUDED from the count, so
    // re-assigning a ticket that this member already holds does not
    // count it against them twice.
    const capacity = await checkCrewCapacity(next, ticket.id);
    if (capacity.atCapacity) {
      // 409, not 403: the crew member is a valid choice, they are just
      // already carrying their share. The UX spec's own 409 copy is
      // "This crew just took another job — pick a different crew."
      //
      // The message carries the counts so the route can pass them to
      // the client; `ApiError`'s third argument is the free-text slot,
      // and the route surfaces it as a `detail` field.
      throw new ApiError(
        409,
        'crew_at_capacity',
        `activeCount=${capacity.activeCount} limit=${capacity.limit}`,
      );
    }
  }

  // Apply the change — as a compare-and-swap on the version the
  // caller read.
  //
  // Two dispatchers assigning the same ticket concurrently both read
  // `assignedCrewId = crew_1`, both pass the scope checks, and both
  // write. Without the version guard the second write silently
  // clobbers the first, and the audit log records two plausible
  // assignments with no indication that one was lost — which is
  // precisely the question the audit trail exists to answer.
  //
  // The assignment does not change the status, but it does bump the
  // version, so a status transition that read this ticket before the
  // assignment also fails its own compare-and-swap rather than
  // overwriting the new assignee.
  const expectedVersion = ticket.version ?? 0;
  const nowIso = new Date().toISOString();
  const count = await db.ticket.updateWhere({
    where: { id: ticket.id, version: expectedVersion },
    data: {
      assignedCrewId: next,
      assignedAt: next !== null ? nowIso : null,
      ...(next !== null && !ticket.firstResponseAt
        ? { firstResponseAt: nowIso }
        : {}),
      version: expectedVersion + 1,
    },
  });
  if (count === 0) {
    // Another writer moved the ticket between our read and our write.
    // The route maps this to 409 so the dispatcher sees "this ticket
    // changed, reload and try again" rather than a silent overwrite.
    throw new ConcurrentWriteError(ticket.id, 'assignedCrewId', expectedVersion);
  }

  // Audit row. Two actions so the dashboard can grep on either.
  const auditAction: 'ticket.assign_crew' | 'ticket.unassign_crew' =
    next === null ? 'ticket.unassign_crew' : 'ticket.assign_crew';
  await writeAudit({
    entityType: 'ticket',
    entityId: ticket.id,
    action: auditAction,
    actorId: session.userId,
    beforeValue: { assignedCrewId: prev },
    afterValue: { assignedCrewId: next },
  });

  const refreshed = await getTicketWithTrail(ticket.id);
  if (!refreshed) {
    // Should not happen — the row was just updated. Surface a
    // 500 via the route's catch.
    throw new ApiError(500, 'post_assign_fetch_failed');
  }
  return { ticket: refreshed, changed: true, auditAction };
}
