-- Add Ticket lifecycle timestamps (routedAt, firstResponseAt, assignedAt, startedAt)
-- and backfill existing rows from TicketTrailEntry / AuditEntry.
-- See docs/CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md §B.4 and finalize.md §4.5.

ALTER TABLE "Ticket"
  ADD COLUMN "routedAt" TIMESTAMP(3),
  ADD COLUMN "firstResponseAt" TIMESTAMP(3),
  ADD COLUMN "assignedAt" TIMESTAMP(3),
  ADD COLUMN "startedAt" TIMESTAMP(3);

-- Backfill routedAt from the earliest 'routed' trail entry per ticket.
UPDATE "Ticket" AS t
SET "routedAt" = sub."ts"
FROM (
  SELECT "ticketId", MIN("timestamp") AS "ts"
  FROM "TicketTrailEntry"
  WHERE "toStatus" = 'routed'
  GROUP BY "ticketId"
) AS sub
WHERE t."id" = sub."ticketId"
  AND t."routedAt" IS NULL;

-- Backfill startedAt from the earliest 'in_progress' trail entry per ticket.
UPDATE "Ticket" AS t
SET "startedAt" = sub."ts"
FROM (
  SELECT "ticketId", MIN("timestamp") AS "ts"
  FROM "TicketTrailEntry"
  WHERE "toStatus" = 'in_progress'
  GROUP BY "ticketId"
) AS sub
WHERE t."id" = sub."ticketId"
  AND t."startedAt" IS NULL;

-- Backfill firstResponseAt from the earliest non-'submitted' trail entry or prioritySetAt.
UPDATE "Ticket" AS t
SET "firstResponseAt" = LEAST(
  COALESCE(sub."ts", t."prioritySetAt"),
  COALESCE(t."prioritySetAt", sub."ts")
)
FROM (
  SELECT "ticketId", MIN("timestamp") AS "ts"
  FROM "TicketTrailEntry"
  WHERE "toStatus" <> 'submitted'
  GROUP BY "ticketId"
) AS sub
WHERE t."id" = sub."ticketId"
  AND t."firstResponseAt" IS NULL
  AND COALESCE(sub."ts", t."prioritySetAt") IS NOT NULL;

UPDATE "Ticket"
SET "firstResponseAt" = "prioritySetAt"
WHERE "firstResponseAt" IS NULL
  AND "prioritySetAt" IS NOT NULL;

-- Backfill assignedAt from the most recent ticket.assign_crew audit entry
-- (falling back to routedAt / createdAt when assignedCrewId is set without audit).
UPDATE "Ticket" AS t
SET "assignedAt" = sub."ts"
FROM (
  SELECT "entityId", MAX("timestamp") AS "ts"
  FROM "AuditEntry"
  WHERE "entityType" = 'ticket'
    AND "action" = 'ticket.assign_crew'
  GROUP BY "entityId"
) AS sub
WHERE t."id" = sub."entityId"
  AND t."assignedCrewId" IS NOT NULL
  AND t."assignedAt" IS NULL;

UPDATE "Ticket"
SET "assignedAt" = COALESCE("routedAt", "createdAt")
WHERE "assignedCrewId" IS NOT NULL
  AND "assignedAt" IS NULL;
