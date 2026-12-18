/**
 * Backend switcher (lib/db-switch.ts).
 *
 * Picks between Prisma + Postgres (production) and the in-memory dev store
 * based on `process.env.CITYFIX_DEV_STORE === '1'`. Keeps the route
 * handlers readable — they import `db` and `getActiveSession` from here
 * and never branch on the env themselves.
 *
 * The Prisma client (lib/db.ts) is untouched.
 */

import { prisma as prismaClient } from './db';
import { getSession as realGetSession } from './auth/session';
import { devGetSession } from './dev-session';
import { devDb, isDevStore, getTicketWithTrail as devGetTicketWithTrail, getTicketsWithTrails as devGetTicketsWithTrails, type DevTicketWithTrail } from './dev-store';
import type { Role, TicketStatus } from '@prisma/client';

// Re-export the dev Db as a tagged type so callers can use it via the same
// names. The Prisma client surface is much richer; we only expose the
// minimum dev-store queries through this module.

/**
 * Whether the in-memory dev store is the active backend.
 *
 * ⚠️ The name is deliberately NOT `useDevStore`. It is not a React
 * hook — it is a plain read of an environment variable — and the
 * `use` prefix makes ESLint's `react-hooks/rules-of-hooks` treat it
 * as one. That rule fires on a call from an async route handler,
 * because an async function is not a component or a hook, and the
 * call looks like a conditional hook call.
 *
 * The rule is deliberately kept at `error` in `eslint.config.mjs`
 * (it catches genuine runtime bugs), so the FIX belongs here: a
 * non-hook should not be named like a hook.
 */
export const isDevStoreMode = (): boolean => isDevStore();

/**
 * Parse the `User.webAuthnChallenge` column back into its payload
 * object.
 *
 * The column is a `String?` in the Prisma schema, so the
 * `{ challenge, expiresAt }` payload is stored as a JSON string.
 * The dev store keeps the object in memory. This helper bridges
 * the two so `db.userWebAuthn.readCredentials(...)` returns the
 * same shape on both backends.
 *
 * Tolerates three shapes because the column has been written by
 * more than one code path over the project's life:
 *   - null / undefined → null
 *   - a JSON string    → parsed
 *   - an object        → returned as-is (defensive; Prisma's
 *     `String?` type would not produce this, but a hand-edited
 *     row could)
 */
function parseChallengeColumn(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'object') return raw;
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed ?? null;
  } catch {
    return null;
  }
}

export const db = {
  city: {
    findUnique: async (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.city.findUnique(args)
        : (await prismaClient.city.findUnique(args)) as Awaited<
            ReturnType<typeof devDb.city.findUnique>
          >,
    findUniqueBySlug: (args: { where: { slug: string } }) =>
      isDevStore()
        ? devDb.city.findUniqueBySlug(args)
        : prismaClient.city.findUnique(args),
    findMany: () =>
      isDevStore()
        ? devDb.city.findMany()
        : prismaClient.city.findMany(),
    findFirst: async (args: { orderBy?: { createdAt: 'asc' | 'desc' } } = {}) => {
      if (isDevStore()) {
        // The dev store honours the SAME `orderBy` the Prisma path
        // honours. This matters: the public activity feed calls
        // `findFirst({ orderBy: { createdAt: 'asc' } })` to pick the
        // platform's PRIMARY city for an anonymous visitor.
        //
        // `city.findMany` sorts by NAME, and "Chattogram City
        // Corporation" sorts before "Dhaka North City Corporation" —
        // so taking the first row of `findMany` would select
        // Chattogram, which is seeded EMPTY. The public landing page
        // would then render an empty feed in dev-store mode (the mode
        // the Playwright suite runs in) while the Prisma path showed
        // Dhaka North. Both paths now agree.
        return devDb.city.findFirst(args);
      }
      return prismaClient.city.findFirst(args);
    },
    create: async (args: {
      data: {
        slug: string;
        name: string;
        nameBn: string | null;
        defaultLanguage: 'bn' | 'en';
        dedupRadiusMeters: number;
      };
    }) =>
      isDevStore()
        ? devDb.city.create(args)
        : (await prismaClient.city.create({
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.city.create>>,
    update: async (args: {
      where: { id: string };
      data: Partial<{
        name: string;
        nameBn: string | null;
        defaultLanguage: 'bn' | 'en';
        dedupRadiusMeters: number;
      }>;
    }) =>
      isDevStore()
        ? devDb.city.update(args as never)
        : (await prismaClient.city.update({
            where: args.where,
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.city.update>>,
    delete: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.city.delete(args)
        : prismaClient.city.delete(args),
  },
  ward: {
    findFirst: (args: { where: { cityId: string }; orderBy?: { number: 'asc' | 'desc' } }) =>
      isDevStore()
        ? devDb.ward.findFirst(args)
        : prismaClient.ward.findFirst(args),
    findMany: (args: { where: { cityId: string } }) =>
      isDevStore()
        ? devDb.ward.findMany(args)
        : prismaClient.ward.findMany({ where: args.where }),
    findUnique: async (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.ward.findUnique(args)
        : (await prismaClient.ward.findUnique(args)) as Awaited<
            ReturnType<typeof devDb.ward.findUnique>
          >,
    create: async (args: {
      data: {
        cityId: string;
        number: number;
        name: string;
        nameBn: string | null;
        polygonGeoJson: string | null;
      };
    }) =>
      isDevStore()
        ? devDb.ward.create(args)
        : (await prismaClient.ward.create({
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.ward.create>>,
    update: async (args: {
      where: { id: string };
      data: Partial<{
        name: string;
        nameBn: string | null;
        polygonGeoJson: string | null;
      }>;
    }) =>
      isDevStore()
        ? devDb.ward.update(args as never)
        : (await prismaClient.ward.update({
            where: args.where,
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.ward.update>>,
    delete: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.ward.delete(args)
        : prismaClient.ward.delete(args),
  },
  department: {
    findMany: (args: { where: { cityId: string } }) =>
      isDevStore()
        ? devDb.department.findMany(args)
        : prismaClient.department.findMany({ where: args.where }),
    findUnique: async (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.department.findUnique(args)
        : (await prismaClient.department.findUnique(args)) as Awaited<
            ReturnType<typeof devDb.department.findUnique>
          >,
    create: async (args: {
      data: {
        cityId: string;
        slug: string;
        name: string;
        nameBn: string | null;
      };
    }) =>
      isDevStore()
        ? devDb.department.create(args)
        : (await prismaClient.department.create({
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.department.create>>,
    update: async (args: {
      where: { id: string };
      data: Partial<{ name: string; nameBn: string | null; slug: string }>;
    }) =>
      isDevStore()
        ? devDb.department.update(args as never)
        : (await prismaClient.department.update({
            where: args.where,
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.department.update>>,
    delete: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.department.delete(args)
        : prismaClient.department.delete(args),
    countByCity: (args: { where: { cityId: string } }) =>
      isDevStore()
        ? devDb.department.countByCity(args)
        : prismaClient.department.count({ where: args.where }),
  },
  category: {
    findMany: async (args: {
      where: { cityId?: string; id?: { in: string[] } };
    }) =>
      isDevStore()
        ? devDb.category.findMany(args)
        : (await prismaClient.category.findMany({
            where: args.where as never,
          })) as Awaited<ReturnType<typeof devDb.category.findMany>>,
    findUnique: async (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.category.findUnique(args)
        : (await prismaClient.category.findUnique(args)) as Awaited<
            ReturnType<typeof devDb.category.findUnique>
          >,
    create: async (args: {
      data: {
        cityId: string;
        departmentId: string | null;
        slug: string;
        name: string;
        nameBn: string | null;
        narrowCategoryPhotoCap: number | null;
      };
    }) =>
      isDevStore()
        ? devDb.category.create(args)
        : (await prismaClient.category.create({
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.category.create>>,
    update: async (args: {
      where: { id: string };
      data: Partial<{
        name: string;
        nameBn: string | null;
        departmentId: string | null;
        narrowCategoryPhotoCap: number | null;
      }>;
    }) =>
      isDevStore()
        ? devDb.category.update(args as never)
        : (await prismaClient.category.update({
            where: args.where,
            data: args.data as never,
          })) as Awaited<ReturnType<typeof devDb.category.update>>,
    delete: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.category.delete(args)
        : prismaClient.category.delete(args),
    countByCity: (args: { where: { cityId: string } }) =>
      isDevStore()
        ? devDb.category.countByCity(args)
        : prismaClient.category.count({ where: args.where }),
  },
  /**
   * Wave 4 / bolt 009-005 — the per-category resolution SLA.
   *
   * The dispatcher SLA countdown chip needs the **target** hours for
   * a ticket's category. The Prisma model has `categoryId` as its
   * unique key, so the read path looks a policy up BY CATEGORY.
   *
   * The dev store mirrors the entity (see `DevSlaPolicy`) — without
   * it, `db.slaPolicy.findUnique(...)` in dev mode is
   * `undefined.findUnique`, a TypeError rather than an empty
   * result, and the dev-mode route spec could never pass.
   */
  slaPolicy: {
    findMany: async (args: {
      where?: { cityId?: string; categoryId?: string | { in: string[] } };
    }) =>
      isDevStore()
        ? devDb.slaPolicy.findMany(args)
        : ((await prismaClient.slaPolicy.findMany({
            where: args.where as never,
          })) as unknown) as Awaited<
            ReturnType<typeof devDb.slaPolicy.findMany>
          >,
    findUnique: async (args: { where: { id?: string; categoryId?: string } }) => {
      if (isDevStore()) return devDb.slaPolicy.findUnique(args);
      // Prisma's `findUnique` requires the field that carries the
      // `@unique` attribute. `SlaPolicy.categoryId` is unique; the
      // policy's own `id` is the primary key. Both are legal
      // `findUnique` keys, so pick whichever the caller supplied.
      if (args.where.id !== undefined) {
        return ((await prismaClient.slaPolicy.findUnique({
          where: { id: args.where.id },
        })) as unknown) as Awaited<
          ReturnType<typeof devDb.slaPolicy.findUnique>
        >;
      }
      return ((await prismaClient.slaPolicy.findUnique({
        where: { categoryId: args.where.categoryId! },
      })) as unknown) as Awaited<
        ReturnType<typeof devDb.slaPolicy.findUnique>
      >;
    },
  },
  /**
   * The crew teams (WO-003).
   *
   * The `Crew` model is a PRODUCTION table, and until the dev store
   * grew its own `crews` collection the dev path could not reach
   * it at all — `lib/admin/users-db.ts` → `listCityCrews` had to
   * short-circuit to `[]` under `isDevStore()`, which pushed
   * `lib/admin/users.ts` → `resolveCrews` onto its SYNTHESIS branch
   * (crews invented from each member's (ward, department) pair).
   *
   * Now that the dev store seeds the same three teams the Prisma
   * seed writes, both backends take the SAME branch and the admin
   * console renders the same crew names in dev and in production.
   */
  crew: {
    findMany: async (args?: {
      where?: { cityId?: string; departmentId?: string | null };
    }) =>
      isDevStore()
        ? devDb.crew.findMany(args)
        : ((await prismaClient.crew.findMany({
            where: args?.where as never,
          })) as unknown) as Awaited<
            ReturnType<typeof devDb.crew.findMany>
          >,
    /**
     * Find one crew by id, or by the `(cityId, name)` compound
     * unique the Prisma model declares (`@@unique([cityId, name])`).
     */
    findUnique: async (args: {
      where: { id?: string; cityId?: string; name?: string };
    }) => {
      if (isDevStore()) return devDb.crew.findUnique(args);
      if (args.where.id !== undefined) {
        return ((await prismaClient.crew.findUnique({
          where: { id: args.where.id },
        })) as unknown) as Awaited<
          ReturnType<typeof devDb.crew.findUnique>
        >;
      }
      return ((await prismaClient.crew.findUnique({
        where: {
          cityId_name: {
            cityId: args.where.cityId!,
            name: args.where.name!,
          },
        },
      })) as unknown) as Awaited<ReturnType<typeof devDb.crew.findUnique>>;
    },
  },
  user: {
    findUnique: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.user.findUnique(args)
        : prismaClient.user.findUnique(args),
    updateProfile: (args: {
      where: { id: string };
      data: { name: string; nameBn: string | null };
    }) =>
      isDevStore()
        ? devDb.user.updateProfile(args)
        : prismaClient.user.update({ where: args.where, data: args.data }),
    // Bolt 005-002-launch (2026-10-13) — the citizen register route
    // looks up `(cityId, phone)` across ALL roles so a non-citizen row
    // sharing the same phone is also caught (the per-city unique
    // index is `(cityId, phone)`, not `(cityId, phone, role)`).
    // `role` is optional so the call site can omit it; when omitted
    // the query returns the first user that matches the other fields
    // regardless of role.
    findFirst: (args: {
      where: { cityId: string; phone: string; role?: string };
    }) =>
      isDevStore()
        ? devDb.user.findFirst(args)
        : prismaClient.user.findFirst(args as never),
    // Bolt 005-001 — used by the anonymous `/api/auth/webauthn/login`
    // route to resolve the admin's `User` row from the email they
    // typed in the browser. The dev store filters by email + role
    // (no cityId scope at this stage because the admin is a
    // cross-city actor); the Prisma path uses `findFirst` on the
    // same shape.
    findFirstByEmail: (args: { where: { email: string; role: string } }) =>
      isDevStore()
        ? devDb.user.findFirstByEmail(args)
        : prismaClient.user.findFirst({ where: args.where } as never),
    create: (args: {
      data: {
        id: string;
        cityId: string;
        role: Role;
        phone: string;
        nid: string;
        name: string;
        passwordHash: string;
        wardId: string;
      };
    }) =>
      isDevStore()
        ? devDb.user.create({ data: args.data })
        : prismaClient.user.create({ data: args.data as never }),
    // v1.1-launch (2026-10-13) — used by the one-shot
    // /api/dev/promote-admin bootstrap so the live admin
    // pages are reachable for the only signed-in user. The
    // dev store does not have a `user.update` (the persona
    // rows are seed-immutable); the Prisma path is the only
    // branch that runs in production. To be removed once
    // the bootstrap is no longer needed.
    update: (args: { where: { id: string }; data: Record<string, unknown> }) =>
      isDevStore()
        ? (() => {
            throw new Error(
              'dev store does not support user.update — promote-admin is prod-only',
            );
          })()
        : prismaClient.user.update(args as never),
    // Bolt 007-002: list users filtered by an arbitrary subset
    // of (cityId, role, wardId, departmentId). Used by the
    // dispatcher crew picker to populate the `<select>`
    // dropdown from the dev store in dev and from Prisma in
    // prod. The dev store is a Map<id, user> so the filter is
    // a single pass; the Prisma path passes the same `where`
    // shape through.
    findMany: (args: {
      where: Partial<{
        cityId: string;
        role: string;
        wardId: string;
        departmentId: string;
      }>;
      orderBy?: { name: 'asc' | 'desc' };
    }) =>
      isDevStore()
        ? devDb.user.findMany(args as never)
        : prismaClient.user.findMany(args as never),
  },
  ticket: {
    findUnique: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.ticket.findUnique(args)
        : prismaClient.ticket.findUnique(args),
    findFirst: (args: {
      where: Partial<{ cityId: string; categoryId: string; status: { in: TicketStatus[] } }>;
    }) =>
      isDevStore()
        ? devDb.ticket.findFirst(args as never)
        : prismaClient.ticket.findFirst(args as never),
    findMany: async (args: {
      where?: Partial<{
        cityId: string;
        categoryId: string;
        reporterId: string;
        /**
         * The assigned crew member — equality or `{ in: [...] }`.
         * Used by the crew-capacity rule. See the dev store's
         * `ticket.findMany` for the NULL-matching semantics.
         */
        assignedCrewId: string | { in: string[] };
        status: { in: TicketStatus[] };
        locationLat: { gte: number; lte: number };
        locationLng: { gte: number; lte: number };
      }>;
      orderBy?: { createdAt: 'asc' | 'desc' };
      take?: number;
      /**
       * Offset pagination — the number of matching rows to skip
       * before the first returned row. Mirrors Prisma's `findMany`
       * (`skip` + `take` = SQL `OFFSET` + `LIMIT`).
       *
       * Added alongside the dev store's implementation (2026-11-21,
       * BUG-5 in finalize.md §6). The dev store used to ADVERTISE
       * `skip` in its argument allowlist while silently ignoring it;
       * now both backends honour it, so a caller can page without
       * knowing which one is in play.
       */
      skip?: number;
    }) =>
      isDevStore()
        ? devDb.ticket.findMany(args as never)
        : ((await prismaClient.ticket.findMany(args as never)) as unknown) as Awaited<
            ReturnType<typeof devDb.ticket.findMany>
          >,
    create: (args: {
      data: {
        cityId: string;
        wardId: string;
        categoryId: string;
        reporterId: string;
        status: TicketStatus;
        locationLat: number;
        locationLng: number;
        locationLabel?: string | null;
        locationLabelBn?: string | null;
        note?: string | null;
        /**
         * The dedup-key backstop (2026-11-08). See
         * `lib/platform/dedup.ts` for the key's construction. A
         * submission that declared a dedup decline passes `null` (or
         * omits it), which makes it exempt from the unique index.
         */
        dedupKey?: string | null;
      };
    }) =>
      isDevStore()
        ? devDb.ticket.create({
            data: {
              ...args.data,
              locationLabel: args.data.locationLabel ?? null,
              locationLabelBn: args.data.locationLabelBn ?? null,
              note: args.data.note ?? null,
              dedupKey: args.data.dedupKey ?? null,
              assignedCrewId: null,
              internalNote: null,
            },
          })
        : prismaClient.ticket.create({ data: args.data as never }),
    update: (args: { where: { id: string }; data: Record<string, unknown> }) =>
      isDevStore()
        ? devDb.ticket.update(args as never)
        : prismaClient.ticket.update(args as never),
    /**
     * CONDITIONAL update — the compare-and-swap primitive.
     *
     * `updateMany` with a compound `where` matches a row only if EVERY
     * clause holds, and returns the number of rows it actually changed.
     * A count of 0 means another writer got there first.
     *
     * This exists because `update` above can only be expressed as
     * `WHERE id = ?`, and an id-only predicate cannot detect a lost
     * update: two concurrent transitions both read status `submitted`,
     * both pass validation, and the second write clobbers the first.
     * With `expectedStatus` (and optionally `expectedVersion`) in the
     * `where` clause, the second write matches zero rows and the
     * caller can reject it.
     *
     * The dev store implements the SAME semantics (see
     * `devDb.ticket.updateWhere`) — deliberately NOT the same
     * behaviour. The dev store's read-then-set pair is atomic only by
     * accident of Node's single-threaded event loop, so a dev-store
     * implementation that skipped the guard would let CI pass while
     * production silently lost updates.
     *
     * `data` may carry `status`, `version` and `resolvedAt`; the
     * caller owns the increment semantics.
     */
    updateWhere: async (args: {
      where: {
        id: string;
        status?: TicketStatus;
        version?: number;
      };
      data: Record<string, unknown>;
    }): Promise<number> => {
      if (isDevStore()) return devDb.ticket.updateWhere(args as never);
      const { count } = await prismaClient.ticket.updateMany({
        where: args.where as never,
        data: args.data as never,
      });
      return count;
    },
    /**
     * Bump the optimistic-lock counter on a ticket without touching
     * anything else. Used by the write paths that mutate a ticket but
     * are NOT status transitions (assign-crew, dedup confirm, priority
     * changes) — they still need to participate in the version
     * discipline so a concurrent status transition cannot silently
     * overwrite their write.
     */
    bumpVersion: async (args: { where: { id: string } }): Promise<void> => {
      if (isDevStore()) {
        devDb.ticket.bumpVersion(args as never);
        return;
      }
      await prismaClient.ticket.updateMany({
        where: { id: args.where.id },
        data: { version: { increment: 1 } },
      });
    },
    /**
     * Batch-load tickets with trails, photos, and denormalised joins in
     * one query (`WHERE id IN (...)`), preserving the requested `ids` order.
     */
    findManyWithTrails: async (ids: string[]): Promise<DevTicketWithTrail[]> => {
      if (ids.length === 0) return [];
      if (isDevStore()) return devGetTicketsWithTrails(ids);
      const rows = await prismaClient.ticket.findMany({
        where: { id: { in: ids } },
        include: {
          trail: {
            orderBy: { timestamp: 'asc' },
            include: { actor: { select: { name: true } } },
          },
          category: { select: { departmentId: true, slug: true, name: true, nameBn: true } },
          ward: { select: { name: true, nameBn: true } },
          city: { select: { name: true, nameBn: true } },
          reporter: { select: { name: true } },
          assignedCrew: { select: { name: true } },
          photos: { orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }] },
        },
      });
      const byId = new Map<string, DevTicketWithTrail>();
      for (const t of rows) {
        byId.set(t.id, {
          id: t.id,
          cityId: t.cityId,
          wardId: t.wardId,
          categoryId: t.categoryId,
          reporterId: t.reporterId,
          assignedCrewId: t.assignedCrewId,
          status: t.status,
          locationLng: t.locationLng,
          locationLat: t.locationLat,
          locationLabel: t.locationLabel,
          locationLabelBn: t.locationLabelBn,
          note: t.note,
          photos: t.photos.map((p) => ({
            id: p.id,
            ticketId: p.ticketId,
            url: p.url,
            uploadedByRole: p.uploadedByRole,
            uploadedAt: p.uploadedAt.toISOString(),
          })),
          internalNote: t.internalNote,
          duplicateOfId: t.duplicateOfId,
          closeReason: t.closeReason,
          feedback: t.feedback ?? null,
          dedupKey: t.dedupKey ?? null,
          version: t.version,
          priority: t.priority,
          prioritySetAt: t.prioritySetAt ? t.prioritySetAt.toISOString() : null,
          createdAt: t.createdAt.toISOString(),
          updatedAt: t.updatedAt.toISOString(),
          resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString() : null,
          routedAt: t.routedAt ? t.routedAt.toISOString() : null,
          firstResponseAt: t.firstResponseAt ? t.firstResponseAt.toISOString() : null,
          assignedAt: t.assignedAt ? t.assignedAt.toISOString() : null,
          startedAt: t.startedAt ? t.startedAt.toISOString() : null,
          trail: t.trail.map((e) => ({
            id: e.id,
            ticketId: e.ticketId,
            toStatus: e.toStatus,
            actorId: e.actorId,
            actorName: e.actor?.name ?? null,
            note: e.note,
            timestamp: e.timestamp.toISOString(),
          })),
          departmentId: t.category?.departmentId ?? null,
          wardName: t.ward?.name ?? null,
          wardNameBn: t.ward?.nameBn ?? null,
          cityName: t.city?.name ?? null,
          cityNameBn: t.city?.nameBn ?? null,
          reporterName: t.reporter?.name ?? null,
          assignedCrewName: t.assignedCrew?.name ?? null,
          categorySlug: t.category?.slug ?? null,
          categoryName: t.category?.name ?? null,
          categoryNameBn: t.category?.nameBn ?? null,
        });
      }
      const ordered: DevTicketWithTrail[] = [];
      for (const id of ids) {
        const hit = byId.get(id);
        if (hit) ordered.push(hit);
      }
      return ordered;
    },
  },
  trail: {
    create: (args: {
      data: { ticketId: string; toStatus: TicketStatus; actorId: string; note?: string | null };
    }) =>
      isDevStore()
        ? devDb.trail.create({ data: { ...args.data, note: args.data.note ?? null } })
        : prismaClient.ticketTrailEntry.create({ data: args.data }),
  },
  /**
   * Bolt 007-001 — ticket photo CRUD. The dev store uses its own
   * `ticketPhoto` namespace; Prisma uses `ticketPhoto.create` /
   * `ticketPhoto.delete` on the `TicketPhoto` model.
   */
  ticketPhoto: {
    create: (args: {
      data: {
        ticketId: string;
        url: string;
        uploadedByRole: 'citizen' | 'crew';
        // Blob-storage metadata (WO-000 platform layer). Optional
        // so the legacy inline data-URL rows keep working
        // unchanged.
        storageKey?: string | null;
        mimeType?: string | null;
        sizeBytes?: number | null;
        width?: number | null;
        height?: number | null;
      };
    }) => {
      if (isDevStore()) return devDb.ticketPhoto.create({ data: args.data });
      return prismaClient.ticketPhoto.create({ data: args.data });
    },
    /**
     * Resolve the citizen's photo list to find the `TicketPhoto.id`
     * at position `idx` (citizen-only) and DELETE that row. Returns
     * the deleted row id (or null when no match — the route maps
     * that to 404). The dev store has its own helper because the
     * dev store does not implement Prisma's positional deletes.
     */
    deleteCitizenAtIndex: async (args: {
      ticketId: string;
      idx: number;
    }): Promise<string | null> => {
      if (isDevStore()) {
        const removed = devDb.ticketPhoto.deleteByCitizenIndex(args);
        return removed?.id ?? null;
      }
      // Prisma path: find the citizen's photo at position `idx`
      // (ordered by `uploadedAt` ASC, filtered to citizen role),
      // then delete it.
      const rows = await prismaClient.ticketPhoto.findMany({
        where: { ticketId: args.ticketId, uploadedByRole: 'citizen' },
        orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      const target = rows[args.idx];
      if (!target) return null;
      await prismaClient.ticketPhoto.delete({ where: { id: target.id } });
      return target.id;
    },
  },
  audit: {
    create: (args: {
      data: {
        entityType: string;
        entityId: string;
        action: string;
        actorId: string;
        beforeValue?: Record<string, unknown> | null;
        afterValue?: Record<string, unknown> | null;
      };
    }) =>
      isDevStore()
        ? devDb.audit.create({
            data: {
              entityType: args.data.entityType as never,
              entityId: args.data.entityId,
              action: args.data.action,
              actorId: args.data.actorId,
              beforeValue: args.data.beforeValue ?? null,
              afterValue: args.data.afterValue ?? null,
            },
          })
        : prismaClient.auditEntry.create({ data: args.data as never }),
    /**
     * Bolt 005-004 — audit dashboard read surface. The dev store's
     * findMany is a thin filter+sort+slice; the Prisma path uses
     * the real `auditEntry.findMany(...)`.
     *
     * COLUMN-NAME ADAPTATION
     * -----------------------
     * The dev store names the audit row's time column `createdAt`
     * (see `DevAuditEntry` in lib/dev-store.ts) and its
     * `findMany` filters/sorts on that key. The Prisma
     * `AuditEntry` model has no `createdAt` column — the column is
     * named `timestamp` (prisma/schema.prisma → `model AuditEntry`).
     *
     * Callers (lib/admin/audit-query.ts) speak the dev-store
     * dialect — `where.createdAt` and `orderBy.createdAt` — so
     * this adapter translates them to the Prisma column names
     * before hitting the database. Without the translation,
     * Prisma rejects the query with
     * `Unknown argument 'createdAt'` and the admin audit
     * dashboard 500s on Postgres (it only ever worked against
     * the in-memory dev store).
     */
    findMany: async (args: {
      where?: {
        actorId?: string;
        action?: string | { in: string[] };
        entityType?: string | { in: string[] };
        createdAt?: { gte?: string; lte?: string; lt?: string };
      };
      orderBy?: { createdAt: 'asc' | 'desc' };
      take?: number;
    }) => {
      if (isDevStore()) {
        return devDb.audit.findMany(args as never);
      }
      const { createdAt, ...restWhere } = args.where ?? {};
      const prismaWhere = {
        ...restWhere,
        ...(createdAt ? { timestamp: createdAt } : {}),
      };
      const prismaArgs = {
        where: prismaWhere,
        ...(args.orderBy
          ? { orderBy: { timestamp: args.orderBy.createdAt } }
          : {}),
        ...(args.take !== undefined ? { take: args.take } : {}),
      };
      return ((await prismaClient.auditEntry.findMany(
        prismaArgs as never,
      )) as unknown) as Awaited<
        ReturnType<typeof devDb.audit.findMany>
      >;
    },
  },
  session: {
    create: (args: {
      data: {
        userId: string;
        cityId: string;
        wardId: string | null;
        departmentId: string | null;
        expiresAt: Date;
      };
    }) =>
      isDevStore()
        ? devDb.session.create({
            data: {
              userId: args.data.userId,
              cityId: args.data.cityId,
              wardId: args.data.wardId,
              departmentId: args.data.departmentId,
              expiresAt: args.data.expiresAt.toISOString(),
            },
          })
        : prismaClient.session.create({ data: args.data }),
    findUnique: async (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.session.findUnique(args)
        : prismaClient.session.findUnique(args),
    delete: async (args: { where: { id: string } }) => {
      if (isDevStore()) devDb.session.delete(args);
      else await prismaClient.session.delete(args);
    },
    update: async (args: {
      where: { id: string };
      data: Partial<{ lastSeenAt: Date }>;
    }) => {
      if (isDevStore()) {
        return devDb.session.update({
          where: args.where,
          data: {
            lastSeenAt: args.data.lastSeenAt
              ? args.data.lastSeenAt.toISOString()
              : new Date().toISOString(),
          },
        });
      }
      return prismaClient.session.update({ where: args.where, data: args.data });
    },
  },
  otp: {
    create: (args: {
      data: {
        userId: string;
        codeHash: string;
        scope: 'registration' | 'login' | 'password-reset';
        expiresAt: Date;
      };
    }) =>
      isDevStore()
        ? devDb.otp.create({
            data: {
              userId: args.data.userId,
              codeHash: args.data.codeHash,
              scope: args.data.scope,
              expiresAt: args.data.expiresAt.toISOString(),
            },
          })
        : prismaClient.otpCode.create({
            data: {
              userId: args.data.userId,
              codeHash: args.data.codeHash,
              scope: args.data.scope,
              expiresAt: args.data.expiresAt,
            },
          }),
    findFirst: (args: {
      where: { userId: string; scope: string };
      orderBy?: { createdAt: 'asc' | 'desc' };
    }) =>
      isDevStore()
        ? devDb.otp.findFirst({
            where: { ...args.where, usedAt: null },
            orderBy: args.orderBy,
          })
        : prismaClient.otpCode.findFirst({
            where: { userId: args.where.userId, scope: args.where.scope, usedAt: null },
            orderBy: args.orderBy,
          }),
    update: (args: {
      where: { id: string };
      data: Record<string, unknown>;
    }) =>
      isDevStore()
        ? devDb.otp.update(args as never)
        : prismaClient.otpCode.update(args as never),
    countRecent: (args: {
      where: { userId: string; scope: string; since: string };
    }) =>
      isDevStore()
        ? devDb.otp.countRecent(args)
        : prismaClient.otpCode.count({
            where: {
              userId: args.where.userId,
              scope: args.where.scope,
              createdAt: { gte: new Date(args.where.since) },
            },
          }),
  },
  dedupFlag: {
    findUnique: (args: { where: { id: string } }) =>
      isDevStore()
        ? devDb.dedupFlag.findUnique(args)
        : prismaClient.dedupFlag.findUnique(args),
    findMany: (args: {
      where?: { cityId?: string; status?: string };
      orderBy?: { flaggedAt: 'asc' | 'desc' };
    }) =>
      isDevStore()
        ? devDb.dedupFlag.findMany(args as never)
        : prismaClient.dedupFlag.findMany(args as never),
    create: (args: {
      data: {
        cityId: string;
        wardId: string;
        departmentId: string | null;
        ticketId: string;
        originalTicketId: string;
        citizenReason: string | null;
      };
    }) =>
      isDevStore()
        ? devDb.dedupFlag.create({ data: args.data })
        : prismaClient.dedupFlag.create({ data: args.data as never }),
    update: (args: { where: { id: string }; data: Record<string, unknown> }) =>
      isDevStore()
        ? devDb.dedupFlag.update(args as never)
        : prismaClient.dedupFlag.update(args as never),
  },
  /**
   * Bolt 005-001 — WebAuthn (mandatory for admin writes).
   * Server-side challenge ledger + per-user credentials read/write.
   * The dev store mirrors the Prisma surface in-process.
   */
  webAuthnChallenge: {
    create: (args: {
      userId: string;
      challenge: string;
      expiresAt: Date;
    }) => {
      const expiresAtIso = args.expiresAt.toISOString();
      if (isDevStore()) {
        return devDb.webAuthnChallenge.create({
          userId: args.userId,
          challenge: args.challenge,
          expiresAt: expiresAtIso,
        });
      }
      return prismaClient.webAuthnChallenge.create({
        data: {
          userId: args.userId,
          challenge: args.challenge,
          expiresAt: args.expiresAt,
        },
      });
    },
    findLatest: async (args: { userId: string }) => {
      if (isDevStore()) {
        return devDb.webAuthnChallenge.findLatest(args);
      }
      const row = await prismaClient.webAuthnChallenge.findFirst({
        where: { userId: args.userId },
        orderBy: { createdAt: 'desc' },
      });
      if (!row) return null;
      return {
        id: row.id,
        userId: row.userId,
        challenge: row.challenge,
        expiresAt: row.expiresAt,
      };
    },
    findById: async (args: { id: string; userId: string }) => {
      if (isDevStore()) {
        // The dev store's `devDb.webAuthnChallenge.findById`
        // requires both id and userId. The assertion route
        // passes `userId: ''` to mean "id-only lookup"
        // (the id is globally unique — a wbc_<uuid> — so
        // a userId is not necessary for the lookup itself;
        // the domain service uses the row's userId as the
        // authority afterward). We delegate to the lower-
        // level `getStore()` for that one case.
        if (args.userId === '') {
          const { getStore } = await import('./dev-store');
          const row = getStore().webAuthnChallenges.get(args.id);
          if (!row) return null;
          return {
            id: row.id,
            userId: row.userId,
            challenge: row.challenge,
            expiresAt: row.expiresAt,
          };
        }
        return devDb.webAuthnChallenge.findById(args);
      }
      const row = await prismaClient.webAuthnChallenge.findUnique({
        where: { id: args.id },
      });
      if (!row) return null;
      if (args.userId !== '' && row.userId !== args.userId) return null;
      return {
        id: row.id,
        userId: row.userId,
        challenge: row.challenge,
        expiresAt: row.expiresAt,
      };
    },
    /**
     * SECURITY_AUDIT finding #6 — consume a challenge once it has
     * authorised a write. The row is DELETED, not flagged: a
     * "consumed" row that `findLatest` still returns would satisfy
     * the guard a second time.
     *
     * Returns `true` when a row was deleted, `false` when there
     * was nothing to delete (already consumed, expired, or owned
     * by another user).
     */
    consume: async (args: { id: string; userId: string }) => {
      if (isDevStore()) {
        return devDb.webAuthnChallenge.consume(args);
      }
      // `deleteMany` rather than `delete`: it is a no-op when the
      // row is already gone, and it lets us scope the delete to the
      // owning user so a challenge can never be consumed by anyone
      // but its owner.
      const result = await prismaClient.webAuthnChallenge.deleteMany({
        where: { id: args.id, userId: args.userId },
      });
      return result.count > 0;
    },
  },
  userWebAuthn: {
    readCredentials: async (userId: string) => {
      if (isDevStore()) {
        return devDb.user.webAuthn.readCredentials(userId);
      }
      const row = await prismaClient.user.findUnique({
        where: { id: userId },
        select: {
          webAuthnCredentials: true,
          webAuthnChallenge: true,
        },
      });
      if (!row) {
        return { webAuthnCredentials: null, webAuthnChallenge: null };
      }
      return {
        webAuthnCredentials: row.webAuthnCredentials as never,
        // `User.webAuthnChallenge` is a `String?` column in the
        // Prisma schema (not a `Json?`), so the payload is stored
        // as a JSON STRING. Parse it back into the object shape
        // the dev store keeps in memory, so the two backends
        // present the same value to callers.
        webAuthnChallenge: parseChallengeColumn(row.webAuthnChallenge),
      };
    },
    writeCredentials: async (
      userId: string,
      credentials: unknown,
    ) => {
      if (isDevStore()) {
        devDb.user.webAuthn.writeCredentials(
          userId,
          credentials as never,
        );
        return;
      }
      await prismaClient.user.update({
        where: { id: userId },
        data: { webAuthnCredentials: credentials as never },
      });
    },
    writeChallenge: async (
      userId: string,
      challenge: unknown,
    ) => {
      if (isDevStore()) {
        devDb.user.webAuthn.writeChallenge(
          userId,
          challenge as never,
        );
        return;
      }
      // `User.webAuthnChallenge` is a `String?` column, so the
      // payload must be serialised to a JSON string. Passing the
      // object straight through makes Prisma reject the update
      // with `Unknown argument 'challenge'` — a 500 that broke
      // EVERY WebAuthn flow against the real database while the
      // in-memory dev store (which stores the object as-is) kept
      // working. That divergence is why the bug survived the
      // dev-store-only test runs.
      const payload =
        challenge === null || challenge === undefined
          ? null
          : JSON.stringify(challenge, (_key, value) =>
              value instanceof Date ? value.toISOString() : value,
            );
      await prismaClient.user.update({
        where: { id: userId },
        data: { webAuthnChallenge: payload },
      });
    },
    bumpCounter: async (
      userId: string,
      credentialId: string,
      newCounter: number,
    ) => {
      if (isDevStore()) {
        devDb.user.webAuthn.bumpCounter(userId, credentialId, newCounter);
        return;
      }
      const row = await prismaClient.user.findUnique({
        where: { id: userId },
        select: { webAuthnCredentials: true },
      });
      const list = (row?.webAuthnCredentials ?? []) as Array<{
        credentialID: string;
        counter: number;
      }>;
      const updated = list.map((c) =>
        c.credentialID === credentialId
          ? { ...c, counter: newCounter }
          : c,
      );
      await prismaClient.user.update({
        where: { id: userId },
        data: { webAuthnCredentials: updated as never },
      });
    },
    revokeCredential: async (
      userId: string,
      credentialId: string,
    ): Promise<{
      removed: {
        credentialID: string;
        credentialPublicKey: Uint8Array;
        counter: number;
        name: string;
        registeredAt: string;
      };
      remaining: number;
    }> => {
      if (isDevStore()) {
        return devDb.user.webAuthn.revokeCredential(userId, credentialId);
      }
      const row = await prismaClient.user.findUnique({
        where: { id: userId },
        select: { webAuthnCredentials: true },
      });
      const list = ((row?.webAuthnCredentials ?? []) as unknown) as Array<{
        credentialID: string;
        credentialPublicKey: Uint8Array;
        counter: number;
        name: string;
        registeredAt: string;
      }>;
      const target = list.find((c) => c.credentialID === credentialId);
      if (!target) {
        throw new Error(`credential ${credentialId} not found`);
      }
      const remaining = list.filter((c) => c.credentialID !== credentialId);
      await prismaClient.user.update({
        where: { id: userId },
        data: { webAuthnCredentials: remaining as never },
      });
      return { removed: target, remaining: remaining.length };
    },
  },
};

export async function getActiveSession() {
  if (isDevStore()) return devGetSession();
  return realGetSession();
}

export type { DevTicketWithTrail };
export { getTicketWithTrail as devGetTicketWithTrail } from './dev-store';

/**
 * Backend-agnostic `getTicketWithTrail`: dev-store
 * delegate in dev, Prisma implementation in prod. Callers
 * (activity, ticket detail, dispatcher, crew, dedup
 * confirmation) `await` this. The shape is the union of
 * the Prisma `Ticket` row + the trail + `departmentId`; the
 * `serializeTicketForRole` consumer in `lib/serializers/ticket.ts`
 * already handles `Date | string` for `createdAt` /
 * `updatedAt` / `resolvedAt` and the trail entry timestamp.
 *
 * v1 launch readiness (2026-10-12): this was a critical
 * gap where the read-side ticket endpoints returned 500 /
 * 404 in production because `getTicketWithTrail` was
 * only implemented for the dev store. The Prisma-side
 * implementation queries the `Ticket` + matching
 * `TicketTrailEntry` rows (ordered by timestamp) + the
 * `Category.departmentId` in a single round trip and
 * returns a `DevTicketWithTrail`-shaped object.
 */
export async function getTicketWithTrail(
  id: string,
): Promise<DevTicketWithTrail | null> {
  if (isDevStore()) return devGetTicketWithTrail(id);
  const t = await prismaClient.ticket.findUnique({
    where: { id },
    include: {
      trail: {
        orderBy: { timestamp: 'asc' },
        // Bolt 008-002 — Story 002: the trail shows WHO moved the
        // ticket ("Rashid marked 'In progress'"). The actor's NAME
        // has to be joined here because the actor id is
        // backend-specific — the dev store's demo personas are
        // `user_crew_rashid`, Postgres's seeded citizens are
        // `seed_cit_01`, so a client-side id→name map only fits
        // ONE backend and printed raw ids on the other.
        include: { actor: { select: { name: true } } },
      },
      category: { select: { departmentId: true, slug: true, name: true, nameBn: true } },
      ward: { select: { name: true, nameBn: true } },
      // Bolt 008-002 — Story 002: city + reporter display names
      // so the route layer can render the ticket's H1 / record
      // fields without a second round-trip. City is a public
      // entity (not PII); the reporter name surfaces on the
      // dispatcher's ticket page where seeing "Rahim" is the
      // whole point of the persona.
      city: { select: { name: true, nameBn: true } },
      reporter: { select: { name: true } },
      // The assigned crew's display name. Same reasoning as the
      // reporter join: the crew id is backend-specific
      // (`user_crew_rashid` vs. a Postgres id), so the name has to
      // be resolved server-side for the staff surfaces to show
      // "Rashid" on every backend.
      assignedCrew: { select: { name: true } },
      // Bolt 007-001: join the new TicketPhoto table ordered by
      // uploadedAt ASC (the canonical ordering the citizen detail
      // page renders). The dev store mirrors this shape via
      // `getTicketWithTrail` so the two paths are interchangeable.
      photos: { orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }] },
    },
  });
  if (!t) return null;
  return {
    id: t.id,
    cityId: t.cityId,
    wardId: t.wardId,
    categoryId: t.categoryId,
    reporterId: t.reporterId,
    assignedCrewId: t.assignedCrewId,
    status: t.status,
    locationLng: t.locationLng,
    locationLat: t.locationLat,
    locationLabel: t.locationLabel,
    locationLabelBn: t.locationLabelBn,
    note: t.note,
    // Bolt 007-001: photos[] is the new source of truth. The
    // legacy `photoUrls` field is dropped from the Prisma
    // ticket model in the same migration that adds this table;
    // callers that still want the un-split list join via the
    // serializer.
    photos: t.photos.map((p) => ({
      id: p.id,
      ticketId: p.ticketId,
      url: p.url,
      uploadedByRole: p.uploadedByRole,
      uploadedAt: p.uploadedAt.toISOString(),
    })),
    internalNote: t.internalNote,
    duplicateOfId: t.duplicateOfId,
    closeReason: t.closeReason,
    // WO-002 — the citizen's post-resolution feedback. Carried
    // through so the dev-store and Prisma paths return the same
    // `DevTicketWithTrail` shape (the dev store keeps it on the
    // ticket row too).
    feedback: t.feedback ?? null,
    // Dedup-key backstop (2026-11-08). Carried through so the
    // dev-store and Prisma paths return the same `DevTicketWithTrail`
    // shape. The key is internal — the citizen serializer strips it.
    dedupKey: t.dedupKey ?? null,
    // Optimistic-lock counter (2026-11-08). Carried through for the
    // same reason: the dev-store mapper spreads the raw row and so
    // keeps `version`, while this mapper enumerates fields by hand.
    //
    // It MUST be here. Every compare-and-swap write reads the
    // version off this row and uses it as the predicate:
    // `db.ticket.updateWhere({ where: { id, version } })`. When this
    // mapper omitted it, `ticket.version ?? 0` silently degraded to
    // `0` and every such write against real Postgres matched zero
    // rows and answered `409 concurrent_write` — even with no
    // competing writer in sight. The dev store kept the field, so
    // the unit suite (which runs against the dev store) stayed green
    // while production was broken.
    //
    // The symptom was a dispatcher who could SEE a report in the
    // queue and open it, but whose "assign crew" save failed and
    // left `assignedCrewId` null — so the crew the dispatcher picked
    // never saw the report assigned to them.
    version: t.version,
    // Triage priority (2026-11-17). Prisma returns the enum value
    // as-is; the dev store holds the same string union.
    // `prioritySetAt` is a Date here and an ISO string in the dev
    // store, so it is normalised to a string for the contract — the
    // same shape `createdAt` / `resolvedAt` take.
    priority: t.priority,
    prioritySetAt: t.prioritySetAt
      ? t.prioritySetAt.toISOString()
      : null,
    // Prisma returns Date objects; DevTicketWithTrail stores
    // ISO strings. The serializer (lib/serializers/ticket.ts)
    // already handles both shapes, so this is a type-only
    // normalisation for the contract.
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
    resolvedAt: t.resolvedAt ? t.resolvedAt.toISOString() : null,
    routedAt: t.routedAt ? t.routedAt.toISOString() : null,
    firstResponseAt: t.firstResponseAt ? t.firstResponseAt.toISOString() : null,
    assignedAt: t.assignedAt ? t.assignedAt.toISOString() : null,
    startedAt: t.startedAt ? t.startedAt.toISOString() : null,
    trail: t.trail.map((e) => ({
      id: e.id,
      ticketId: e.ticketId,
      toStatus: e.toStatus,
      actorId: e.actorId,
      // The actor's display name, joined server-side. `null` when
      // the join is missing (e.g. an actor row was deleted) — the
      // UI then falls back to the role label.
      actorName: e.actor?.name ?? null,
      note: e.note,
      timestamp: e.timestamp.toISOString(),
    })),
    departmentId: t.category?.departmentId ?? null,
    // Denormalised ward name(s) for the citizen-facing serializer.
    // t.ward is the joined Ward row; `nameBn` is nullable in the
    // schema so we coalesce both fields to `null` when missing.
    wardName: t.ward?.name ?? null,
    wardNameBn: t.ward?.nameBn ?? null,
    // Bolt 008-002 — Story 002: city + reporter display names.
    // Mirrors the dev-store path so the two branches return the
    // same `DevTicketWithTrail` shape.
    cityName: t.city?.name ?? null,
    cityNameBn: t.city?.nameBn ?? null,
    reporterName: t.reporter?.name ?? null,
    assignedCrewName: t.assignedCrew?.name ?? null,
    // Denormalised category display fields. `slug` is the machine
    // key the UI switches on to pick a glyph; the names are the
    // human label. Without these the staff surfaces had to render
    // the raw `cat_*` id.
    categorySlug: t.category?.slug ?? null,
    categoryName: t.category?.name ?? null,
    categoryNameBn: t.category?.nameBn ?? null,
  };
}

// Re-export common types for callers that don't want to import @prisma/client directly.
export type { Role, TicketStatus };
