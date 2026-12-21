# CityFix — Database Schema, Geometry & Seeding Reference

Source of truth: [`prisma/schema.prisma`](../prisma/schema.prisma) · Seed script: [`prisma/seed.ts`](../prisma/seed.ts) · Dual-backend facade: [`lib/db-switch.ts`](../lib/db-switch.ts)

CityFix runs against **PostgreSQL 16** via Prisma in production and local DB mode, and mirrors the exact same contracts in an in-memory store (`lib/dev-store.ts`) when `CITYFIX_DEV_STORE=1`.

---

## 1. Entity Relationship Overview

```
City (1) ──┬──< Ward (N)           [polygonGeoJson: Polygon | MultiPolygon]
           ├──< Department (N)
           ├──< Crew (N)           ──? Department
           ├──< Category (N)       ──? Department
           │        └── (1) SlaPolicy [resolveHours]
           ├──< User (N)           ──? Crew, Ward, Department
           │        ├──< OtpCode
           │        ├──< WebAuthnChallenge
           │        ├──< PushSubscription
           │        └──< AuditEntry
           └──< Ticket (N)         ──> Ward, Category, User(reporter), User?(assignedCrew)
                    ├──< TicketTrailEntry
                    ├──< TicketPhoto [uploadedByRole: 'citizen' | 'crew']
                    └──< DedupFlag   [flagged ticket <-> original ticket]

Session (standalone table indexing userId + city/ward/department scope)
```

---

## 2. Enums (4)

| Enum | Values | Notes |
|---|---|---|
| `Role` | `citizen`, `dispatcher`, `crew`, `admin` | Bound to `User.role` and enforced by `requireRole()` |
| `TicketStatus` | `submitted`, `routed`, `in_progress`, `resolved`, `closed`, `cancelled` | `resolved`, `closed`, `cancelled` are terminal states in `lib/platform/transitions.ts` |
| `TicketPriority` | `low`, `normal`, `high`, `urgent` | Defaults to `low` on citizen submit; only dispatchers may raise/change it (`prioritySetAt`) |
| `DedupFlagStatus` | `pending`, `confirmed`, `dismissed` | Status of a citizen-declined duplicate waiting for dispatcher review |

---

## 3. Models (16)

### 3.1 Multi-Tenant City Configuration

| Model | Key Fields & Uniques | Purpose |
|---|---|---|
| `City` | `slug` (`@unique`), `name`, `nameBn`, `defaultLanguage` (`bn`), `dedupRadiusMeters` (`50`), `status` (`setup` \| `live` \| `paused`) | Top-level tenant boundary; newly created cities start in `setup` until explicitly activated |
| `Ward` | `@@unique([cityId, number])`, `polygonGeoJson` (nullable text) | Administrative ward boundary stored as bare RFC 7946 `Polygon` or `MultiPolygon` JSON (validated by `lib/admin/ward-polygon.ts`) |
| `Department` | `@@unique([cityId, slug])`, `name`, `nameBn` | Operational department (e.g., Streetlight Maintenance, Roads & Drainage, Waste Management) |
| `Crew` | `@@unique([cityId, name])`, `departmentId` (optional) | Named field-crew team for grouping crew users and aggregating dispatcher performance |
| `Category` | `@@unique([cityId, slug])`, `departmentId` (optional), `narrowCategoryPhotoCap` (`Int?`) | Issue taxonomy; links a report to its responsible department (null = cross-dept like `other`) and optional per-category photo cap (e.g., `2` for `streetlight`, default `3`) |
| `SlaPolicy` | `categoryId` (`@unique`), `@@unique([cityId, categoryId])`, `resolveHours` (`Int`) | Per-category resolution SLA window (hours from `routed` to `resolved`) |

### 3.2 Identity, Auth & Notifications

| Model | Key Fields & Uniques | Purpose |
|---|---|---|
| `User` | `@@unique([cityId, phone])`, `@@unique([cityId, email])`, `role`, `nid`, `passwordHash`, `status` (`active` \| `invited` \| `disabled`), `wardId`, `departmentId`, `crewId`, `languageOverride`, `webAuthnCredentials` (`Json?`) | Stores all 4 roles. Citizens use `phone` + `nid`; admin uses `email` + WebAuthn; dispatchers/crew bind to `(cityId, wardId, departmentId)` |
| `OtpCode` | `userId`, `codeHash` (Argon2), `scope`, `expiresAt`, `usedAt`, `attempts` | One-time SMS verification codes; never stored in plaintext |
| `WebAuthnChallenge` | `userId`, `challenge`, `expiresAt` | Server-side challenge ledger; **one-shot consumed** on admin write step-up or assertion |
| `Session` | `id`, `userId`, `cityId`, `wardId`, `departmentId`, `expiresAt`, `lastSeenAt` | Server-backed session row referenced by HMAC-signed `cityfix_session` cookie (14-day TTL) |
| `PushSubscription` | `endpoint` (`@unique`), `userId`, `p256dh`, `auth` | Browser Web Push subscriptions scoped to citizen reporters |

### 3.3 Tickets, Media, Audit & Dedup

| Model | Key Fields & Uniques | Purpose |
|---|---|---|
| `Ticket` | `@@unique([cityId, dedupKey])`, `status`, `priority`, `prioritySetAt`, `locationLat`, `locationLng`, `assignedCrewId`, `internalNote`, `feedback`, `duplicateOfId`, `closeReason`, `version`, lifecycle timestamps | Core civic report row (see patterns below) |
| `TicketTrailEntry` | `ticketId`, `toStatus`, `actorId`, `note`, `timestamp` | Append-only citizen-visible timeline; staff `actorId` is anonymized to `"City corporation"` in citizen serializer |
| `TicketPhoto` | `ticketId`, `url`, `storageKey`, `mimeType`, `sizeBytes`, `width`, `height`, `uploadedByRole` (`citizen` \| `crew`), `uploadedAt` | Normalized before/after media; partitioned by `uploadedByRole` |
| `AuditEntry` | `entityType`, `entityId`, `action`, `actorId`, `beforeValue` (`Json?`), `afterValue` (`Json?`), `timestamp` | Append-only operational & compliance log across tickets, city config, users, and dedup flags |
| `DedupFlag` | `cityId`, `wardId`, `departmentId`, `ticketId`, `originalTicketId`, `citizenReason`, `status`, `resolvedById`, `resolvedAt` | Tracks citizen-declined duplicate matches for manual dispatcher adjudication |

---

## 4. Notable Schema Design Patterns

1. **Optimistic Concurrency (`Ticket.version`)**: Every status transition and staff write (`assignCrew`, `priority`, dedup confirm) uses `updateWhere` matching `id` + expected `status`/`version` and increments `version`, preventing lost updates (`409` on race).
2. **Nullable Unique Dedup Backstop (`Ticket.dedupKey`)**: Stores a deterministic hash of `(cityId, categoryId, lat, lng)` for un-declined open reports. Because PostgreSQL treats `NULL` values in a `UNIQUE` index as distinct, citizen-declined duplicates (`dedupKey = null`) can be created alongside the original without index collisions, and `dedupKey` is cleared when leaving open states (`resolved` / `closed` / `cancelled`).
3. **Lifecycle Timestamps on `Ticket`**: `routedAt`, `firstResponseAt`, `assignedAt`, `startedAt`, and `resolvedAt` allow direct SQL KPI/monitor queries without scanning `TicketTrailEntry` on every request.
4. **Hot-Path Compound Indexes**: `(cityId, createdAt)`, `(cityId, reporterId)`, `(cityId, assignedCrewId)`, `(cityId, categoryId)`, `(cityId, priority)`, `(cityId, status)`, `(cityId, wardId)` keep list routes sorted without full-table sorts.

---

## 5. Migrations (8)

Located in `prisma/migrations/`:

1. `20261012102438_init` — Initial tables, city setup, users, tickets, trail, audit.
2. `20261013000000_add_ticket_photo` — Normalized `TicketPhoto` table with `uploadedByRole` & blob metadata.
3. `20261027140000_platform_gaps` — Crews, SLA policies, WebAuthn challenges, push & dedup flag tables.
4. `20261108120000_ticket_version` — Added `Ticket.version` optimistic lock column.
5. `20261108140000_ticket_dedup_key` — Added `Ticket.dedupKey` and `@@unique([cityId, dedupKey])`.
6. `20261117090000_ticket_priority` — Added `TicketPriority` enum, `priority`, and `prioritySetAt`.
7. `20261122120000_hot_path_indexes` — Added compound query indexes on `Ticket`, `Category`, `User`, `TicketTrailEntry`, and `AuditEntry`.
8. `20261218120000_ticket_lifecycle_timestamps` — Added and backfilled `routedAt`, `firstResponseAt`, `assignedAt`, and `startedAt`.

Apply migrations with:
```sh
npm run db:migrate:deploy
```

---

## 6. Seeded Data (`prisma/seed.ts` & `prisma/seed-tickets.ts`)

Running `npm run db:seed` (or `npm run db:setup`) is idempotent and creates:

- **City:** `dhaka-north` (*Dhaka North City Corporation*, default language `bn`, dedup radius `50m`).
- **Wards (54):** DNCC Wards 1–54 loaded with official WGS84 boundaries from `prisma/geo/dncc-wards.geojson` (bare `Polygon` for 52 wards, `MultiPolygon` for wards 16 and 32). Existing non-empty admin-edited polygons are preserved on re-seed.
- **Departments (3):** `streetlight-maintenance`, `roads-drainage`, `waste-management`.
- **Categories (5) & SLA Policies:**
  - `streetlight` (*Broken streetlight*) -> `streetlight-maintenance`, `72h` SLA, `narrowCategoryPhotoCap = 2`
  - `pothole` (*Pothole / road damage*) -> `roads-drainage`, `168h` SLA
  - `drainage` (*Drainage blocked*) -> `roads-drainage`, `120h` SLA
  - `garbage` (*Garbage not collected*) -> `waste-management`, `48h` SLA
  - `other` (*Other*) -> no fixed department (`null`), `168h` SLA
- **Crew Teams (3) & 6 Personas:** Demo password `12345678` (hashed with Argon2id matching `lib/auth/password.ts`) — see [QA_USER_FLOWS.md](QA_USER_FLOWS.md) for full login table.
- **Sample Tickets:** Realistic open, in-progress, resolved, and dedup-flagged tickets seeded via `prisma/seed-tickets.ts` matching `lib/dev-store.ts`.
