# CityFix — Domain Workflows, SLA, Dedup & Privacy Rules

This document explains how CityFix's core domain rules connect across route handlers, `lib/` services, and serializers.

---

## 1. Ticket State Machine (`lib/platform/transitions.ts`)

Every status change passes through `transitionTicket()`, which executes inside `runInTransaction()` (`lib/platform/transaction.ts`) with a compare-and-swap predicate on `{ id, status, version }`:

```
                 ┌───────────────────────────┐
                 ▼                           │
  [submitted] ──► [routed] ──► [in_progress] ──► [resolved] (terminal)
       │             │               │
       ▼             ▼               ▼
  [cancelled]   [cancelled]     [cancelled] (terminal)

  [closed] (terminal — used on confirmed dedup closure / final close)
```

### Allowed Transitions
| From | Allowed Next States | Notes |
|---|---|---|
| `submitted` | `routed`, `cancelled` | Entering `routed` stamps `routedAt` and starts the SLA clock |
| `routed` | `in_progress`, `cancelled` | Crew starts work (`startedAt`) |
| `in_progress` | `resolved`, `cancelled` | Crew marks issue resolved (`resolvedAt`) |
| `resolved` | *(none)* | Terminal; clears `dedupKey` so future recurrences at that spot can be reported |
| `closed` | *(none)* | Terminal; used when a duplicate flag is confirmed (`duplicateOfId` + `closeReason='duplicate'`) |
| `cancelled` | *(none)* | Terminal; clears `dedupKey` |

### Atomicity & Conflict Handling
- Each transition atomically updates `Ticket` (incrementing `version`), appends a `TicketTrailEntry`, and appends an `AuditEntry` (`ticket.transition`).
- Invalid transitions throw `InvalidTransitionError` (HTTP `409` on `/api/tickets/[id]/transition`, `422` on v1 dispatcher/crew transition routes — see `lib/docs/openapi.ts`).
- Stale concurrent writers match 0 rows on `updateWhere` and throw `ConcurrentTransitionError` / `ConcurrentWriteError` (`409`), leaving zero orphaned trail or audit entries.

---

## 2. Ward Lookup & Scope Routing

- **Coordinate lookup (`lib/geo/ward-lookup.ts`):** When a citizen pins a location on the map in `/report/location`, coordinates are tested against the city's `Ward.polygonGeoJson` polygons (`Polygon` and `MultiPolygon` via `lib/geo/polygon-test.ts`) to resolve the matching ward.
- **Department derivation (`lib/auth/guards.ts`):** A ticket's department comes from `Category.departmentId`, not the ticket row itself.
  - Categories bound to a department (e.g., `streetlight` -> `streetlight-maintenance`) are visible only to dispatchers/crew matching `(cityId, wardId, departmentId)`.
  - Categories with `departmentId = null` (e.g., `other`) are accessible to any dispatcher/crew member in that `(cityId, wardId)`.
- **Admins:** Bypass ward and department scope within their city (`requireSameCity`), subject to WebAuthn step-up on writes.

---

## 3. Duplicate Detection & Dispatcher Review (`lib/platform/dedup.ts`)

Duplicate handling uses a **prompt-first, database-backstopped** design:

1. **Spatial Scan (`checkDedup`):** On `POST /api/tickets`, queries open tickets (`submitted`, `routed`, `in_progress`) in the same `(cityId, categoryId)` within `City.dedupRadiusMeters` (default `50m`) using a bounding-box pre-filter and Haversine distance.
2. **Match Prompt (`200 OK`):** If an open match exists and `dedupDeclineTicketId` was not sent, no ticket is created; the API logs `ticket.dedup_detected` and returns `{ dedup_match: true, existing_ticket_id, distance_meters, existing_status }`.
3. **Database Race Backstop (`dedupKey`):** For non-declined submissions, `computeDedupKey(cityId, categoryId, lat, lng)` is saved to `Ticket.dedupKey` (`@@unique([cityId, dedupKey])`). If two identical reports race concurrently, Postgres rejects the second insert (`isDedupConflict`), and the route re-scans and returns the same `200 dedup_match` response instead of a `500`.
4. **Citizen Decline (`dedupDeclineTicketId`):** If the citizen explicitly declines ("not the same issue"), `dedupKey` is left `null`, the new ticket is created, and a `DedupFlag` (`status: 'pending'`) is surfaced on `/dispatcher/dedup`:
   - **Confirm duplicate** (`/api/v1/dispatcher/dedup-flags/[id]/confirm`): closes the flagged ticket (`duplicateOfId` set, `closeReason: 'duplicate'`, `dedupKey` cleared) and marks the flag `confirmed`.
   - **Dismiss** (`/api/v1/dispatcher/dedup-flags/[id]/dismiss`): marks the flag `dismissed` and leaves both tickets open.

---

## 4. Triage Priority vs. SLA Countdown

CityFix deliberately separates **urgency/ordering** from **promised deadlines**:

- **Priority (`lib/dispatcher/priority.ts`):** `low` (untriaged default) < `normal` < `high` < `urgent`. Only dispatchers change priority (`/api/v1/dispatcher/tickets/[id]/priority`), stamping `prioritySetAt` and logging `ticket.priority`.
- **SLA Countdown (`lib/dispatcher/sla.ts`, `lib/dispatcher/sla-resolve.ts`):**
  - The target `resolveHours` comes from `SlaPolicy` for the ticket's `categoryId`.
  - **Clock start:** Starts at the earliest `routed` entry (`slaStartedAt`), **not** at `submitted`. An unrouted ticket reports `not_started` (`slaTone: 'not_started'`).
  - **Open ticket tones:**
    - `on_track`: `remainingHours > 0.5 * targetHours`
    - `at_risk`: `0 < remainingHours <= 0.5 * targetHours` (urgent warning band at `<= 0.25 * targetHours`)
    - `breached`: `remainingHours <= 0`
  - **Resolved ticket tones (`computeMetSlaState`):** `met` if resolved before `dueAt`, otherwise `breached`. If a category has no `SlaPolicy`, `slaTone` is `null` ("no target").

---

## 5. Crew Assignment & Capacity (`lib/dispatcher/assign-crew.ts`, `crew-capacity.ts`)

When assigning a ticket (`POST /api/v1/dispatcher/tickets/[id]/assign-crew`):
1. Verifies dispatcher `(cityId, wardId, departmentId)` scope.
2. Verifies target user has `role === 'crew'`, matches `ticket.wardId`, and matches the ticket's category department (when scoped).
3. Enforces `CREW_CAPACITY_LIMIT = 5` active tickets (`submitted`, `routed`, `in_progress`). Terminal tickets (`resolved`, `closed`, `cancelled`) do not count toward load. Exceeding capacity returns `409`.
4. Uses optimistic `version` compare-and-swap and writes `ticket.assign_crew` / `ticket.unassign_crew` audit events.

---

## 6. Photo Pipeline & Privacy Serialization

- **Client Downscale (`lib/photo/downscale.ts`):** Photos are resized/compressed client-side (`1600px`, quality `0.80`) before upload.
- **Category Photo Caps:** Standard categories default to `3` photos; narrow categories like `streetlight` set `narrowCategoryPhotoCap = 2`. API Zod schema hard-caps arrays at `5` and payload size via `MAX_PHOTO_URL_CHARS`.
- **Blob Storage (`lib/storage/blob.ts`):** Supports inline data URLs (`dev` / fallback), local filesystem (`BLOB_PROVIDER=local`), or S3/R2 (`BLOB_PROVIDER=s3`).
- **PII & Role Serialization (`lib/serializers/ticket.ts`, `trail.ts`):**
  - **Citizens** never receive `assignedCrewId` or `internalNote`; trail entries show `actorName` as `"City corporation"` / `"সিটি কর্পোরেশন"`.
  - Photos partition into `beforePhotoUrls` (`uploadedByRole === 'citizen'`) and `afterPhotoUrls` (`uploadedByRole === 'crew'`).
  - Internal marker-shaped trail notes (`^[a-z_]+:`) are rewritten via `applyCitizenTrailFilter` into localized human messages (e.g., after-photo added).

---

## 7. Admin Write Security (`lib/auth/webauthn.ts`)

Every mutating endpoint under `/api/v1/admin/*` runs `requireWebAuthn(session)`:
- Checks for an active, unexpired `WebAuthnChallenge` row owned by the admin (within the 5-minute TTL) and **deletes it atomically on consumption**.
- One WebAuthn assertion authorizes **exactly one** admin write; subsequent writes prompt the user for a fresh step-up via `POST /api/auth/webauthn/step-up`.
- In `NODE_ENV=production`, `assertWebAuthnProdConfig()` refuses requests if `WEBAUTHN_RP_ID === 'localhost'` or `WEBAUTHN_RP_ORIGIN` is not `https://`.
