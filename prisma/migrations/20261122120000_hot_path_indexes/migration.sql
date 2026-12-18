-- Hot-path indexes (2026-11-22).
--
-- THE GAP
-- -------
-- The schema carried a good set of single-column indexes but no
-- COMPOUND index on any of the columns the hot list queries
-- actually filter and sort by. Every one of these queries was
-- asking Postgres to do a sequential scan of the whole table and
-- then sort in memory:
--
--   - the dispatcher's queue         `WHERE cityId = ? AND status IN (...)  ORDER BY createdAt`
--   - the crew's ticket list         `WHERE cityId = ? AND status IN (...)  ORDER BY createdAt`
--   - the dispatcher's map pins       `WHERE cityId = ? AND status IN (...)  ORDER BY createdAt`
--   - the citizen's own reports      `WHERE cityId = ? AND reporterId = ?   ORDER BY createdAt`
--   - the admin audit dashboard      `WHERE timestamp BETWEEN ? AND ?       ORDER BY timestamp DESC`
--
-- The existing `Ticket_cityId_status_idx` on `(cityId, status)`
-- narrows the scan to the city's open tickets, but it carries no
-- `createdAt`, so the `ORDER BY createdAt` still needs a sort. On a
-- city with a few hundred thousand tickets that sort is the
-- dominant cost of the request, and it is the same cost on every
-- single list load — the page the dispatcher reloads every few
-- seconds.
--
-- The fix is to give Postgres the compound indexes that match the
-- predicates as written, so the filter AND the ordering are both
-- satisfied by one index scan with no sort step.
--
-- WHY THESE EXACT COMBINATIONS
-- -----------------------------
-- Every compound index below is ordered (equality columns first,
-- then the sort column), because that is the order Postgres can
-- use for a single scan:
--
--   WHERE cityId = ? AND status IN (...) ORDER BY createdAt
--     → the `cityId` prefix pins the city, `createdAt` carries the
--       order.
--
-- The `status` column is deliberately NOT in the compound index
-- for these three. Postgres cannot use an index to satisfy an
-- `IN (...)` range on a middle column and still deliver the
-- ordering, so a `(cityId, status, createdAt)` index would give the
-- `IN` a usable prefix but push the sort back into memory. The
-- existing `(cityId, status)` index already narrows the candidate
-- set; the compound `(cityId, createdAt)` lets the ORDER BY ride
-- along for free. Postgres will bitmap-and the two.
--
-- WHAT CHANGES AND WHAT DOES NOT
-- -------------------------------
-- This migration is ADDITIVE only — eight `CREATE INDEX` statements.
-- No column is added, renamed or dropped; no row is rewritten; no
-- constraint is altered. The dev store is unaffected (it is
-- in-memory and has no indexes at all).
--
-- The one behavioural consequence is worth stating plainly: a
-- `CREATE INDEX` on Postgres takes an `ACCESS EXCLUSIVE` lock only
-- for the brief moment it registers the index in the catalog — the
-- bulk scan that builds it happens under a `SHARE` lock, so
-- concurrent reads and writes continue. The index build does
-- consume I/O, so on a large table it is worth running during a
-- quiet window. `CREATE INDEX CONCURRENTLY` would avoid the lock
-- entirely but cannot run inside a transaction, and Prisma's
-- migration runner wraps each migration in one — so the plain form
-- is what a Prisma-managed migration can carry.

-- ── The Ticket list paths ────────────────────────────────────────
--
-- Every list route filters by city and sorts by createdAt. The
-- compound index lets Postgres deliver the rows already in order.
CREATE INDEX "Ticket_cityId_createdAt_idx" ON "Ticket"("cityId", "createdAt");

-- The citizen's own reports: `WHERE cityId = ? AND reporterId = ?`.
-- The `reporterId` equality comes second, after the city prefix.
CREATE INDEX "Ticket_cityId_reporterId_idx" ON "Ticket"("cityId", "reporterId");

-- The crew's assigned work: `WHERE cityId = ? AND assignedCrewId = ?`.
-- Today only `@@index([assignedCrewId])` exists, with no city
-- prefix — so a query scoped to one city still walks every
-- assignment of every crew member in every city.
CREATE INDEX "Ticket_cityId_assignedCrewId_idx" ON "Ticket"("cityId", "assignedCrewId");

-- The list category filter: `WHERE cityId = ? AND categoryId = ?`.
CREATE INDEX "Ticket_cityId_categoryId_idx" ON "Ticket"("cityId", "categoryId");

-- ── The User scope paths ─────────────────────────────────────────
--
-- The dispatcher's crew picker (`lib/dispatcher/list-crew-for-ward.ts`)
-- reads `WHERE cityId = ? AND role = 'crew' AND wardId = ?`. The
-- ward and the department are the two scope columns the API reads
-- off a user row; both are unindexed today, so a city-wide scan
-- filtered in JS is the only option.
CREATE INDEX "User_cityId_wardId_idx" ON "User"("cityId", "wardId");
CREATE INDEX "User_cityId_departmentId_idx" ON "User"("cityId", "departmentId");

-- ── The Category join path ───────────────────────────────────────
--
-- A ticket's department is derived from its CATEGORY
-- (`Category.departmentId`), not from a hardcoded category id. The
-- category→department join therefore runs on every list request,
-- and `Category.departmentId` has no index of its own.
CREATE INDEX "Category_departmentId_idx" ON "Category"("departmentId");

-- ── The trail and audit aggregates ───────────────────────────────
--
-- The adoption dashboard derives "time to route" and "time to
-- acknowledge" from the trail entries whose `toStatus` is 'routed'
-- and 'in_progress' (lib/admin/adoption.ts). Filtering the trail by
-- `toStatus` has no index today.
CREATE INDEX "TicketTrailEntry_toStatus_idx" ON "TicketTrailEntry"("toStatus");

-- The audit dashboard's range query:
-- `WHERE timestamp BETWEEN ? AND ? ORDER BY timestamp DESC`
-- (lib/admin/audit-query.ts → the `timestamp` column). The existing
-- `AuditEntry_actorId_timestamp_idx` only serves the
-- actor-scoped variant; the un-scoped range scan has no index.
CREATE INDEX "AuditEntry_timestamp_idx" ON "AuditEntry"("timestamp");
