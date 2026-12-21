# Contributing to CityFix

Welcome to **CityFix** (`SafetyManagement`). This guide covers the coding invariants, verification checks, and workflow rules enforced by this repository's tests and CI pipeline.

---

## 1. Before You Write Code

1. Read [README.md](README.md) for the high-level architecture, tech stack, and setup steps.
2. Read [runbook.md](runbook.md) if working on Windows/WSL2 (covers local port conflicts and Docker Postgres setup).
3. Browse [docs/README.md](docs/README.md) to locate the right reference doc for your area.
4. Keep [AGENTS.md](AGENTS.md) and `.specsmd/aidlc/memory-bank/standards/rules/` in mind — several rules below are enforced by automated tests.

---

## 2. Non-Negotiable Architecture Rules

### 2.1 Dual-Backend Data Access (`lib/db-switch.ts`)
- **Never** import `prisma` directly in `app/api/**/route.ts` or write raw SQL (`$queryRaw` / `$executeRaw`).
- Route handlers and services read and write through `db` from `lib/db-switch.ts`, which transparently routes to PostgreSQL (via Prisma) in normal mode or the in-memory store (`lib/dev-store.ts`) when `CITYFIX_DEV_STORE=1`.
- Any new data operation or index behavior added to Prisma must work identically in `lib/dev-store.ts` so unit tests and Playwright route specs (`CITYFIX_DEV_STORE=1`) test real semantics.

### 2.2 Thin Route Handlers & Zod Validation
- Keep `app/api/**/route.ts` thin: authenticate (`getActiveSession()` + `lib/auth/guards.ts`), validate input with Zod, call `lib/` service functions, and serialize responses via `lib/serializers/`.
- **Photo pre-check:** On routes accepting photo uploads (`POST /api/tickets`, crew photo upload), call `hasOversizedPhoto(body)` from `lib/photo/payload.ts` *before* Zod parsing so oversized photos return HTTP `413` (`photo_too_large`) instead of a generic `400` Zod `too_big` error.
- **Photo URL safety:** Always validate image URLs with `isAcceptablePhotoUrl` (`lib/format/photo-url.ts`) to block `javascript:` or `data:text/html` payloads.

### 2.3 Concurrency, Transactions & Audit Guarantees
- Ticket status transitions **must** go through `transitionTicket()` in `lib/platform/transitions.ts` (atomic compare-and-swap on `status` + `version`, inside `runInTransaction()` from `lib/platform/transaction.ts`, writing `TicketTrailEntry` + `AuditEntry` together).
- Non-status ticket mutations (`assignCrew`, priority updates, dedup confirmation) must also use `updateWhere` with optimistic `version` checks and emit `AuditEntry` records via `writeAudit()` (`lib/platform/audit.ts`).

### 2.4 Role Isolation & PII Boundary
- Enforce scope on every staff route:
  - `requireRole(session, ...)`
  - `requireSameCity(session, cityId)`
  - `requireScope(session, wardId, departmentId)` (`departmentId === null` means unassigned/cross-department category like `other`).
- Admin write endpoints **must** invoke `requireWebAuthn` (`lib/auth/guards.ts`), which consumes one `WebAuthnChallenge` row per ceremony (one-shot authorization per write).
- Citizen-facing responses must go through `serializeTicketForRole` (`lib/serializers/ticket.ts`) so `assignedCrewId`, `internalNote`, and staff actor identities (`"City corporation"` / `"সিটি কর্পোরেশন"`) are stripped or anonymized.

### 2.5 Bilingual Copy (`lib/i18n/keys.ts`)
- Never hard-code user-facing English or Bangla strings inside components or API responses.
- Add keys to `TRANSLATIONS` in `lib/i18n/keys.ts` with both `bn` (primary) and `en` values.
- Verify key completeness and placeholder parity with:
  ```sh
  npm run check:i18n
  ```

### 2.6 OpenAPI Contract Parity (`lib/docs/openapi.ts`)
- `lib/docs/openapi.ts` is the TypeScript source of truth for the API spec served at `GET /api/docs/spec` and Swagger UI at `GET /api/docs`.
- Whenever you add, rename, or remove an HTTP handler under `app/api/**/route.ts`:
  1. Update `lib/docs/openapi.ts`.
  2. Regenerate the JSON artifact:
     ```sh
     npm run docs:generate
     ```
  3. Confirm `tests/unit/docs/openapi-route-parity.test.ts` passes (unit tests fail on any mismatch between route handlers and OpenAPI paths/methods).

---

## 3. Local Development Workflows

### Dev-Store Mode (Fastest, No Postgres Required)
```sh
npm install
npm run db:generate
npm run dev:feat     # runs Next.js on http://localhost:3000 with CITYFIX_DEV_STORE=1
```

### Real PostgreSQL Mode
```sh
npm run db:setup     # runs prisma migrate deploy + idempotent seed
npm run dev          # or npm run dev:store for isolated .next-store build dir
```
> **Note:** On Windows with WSL2/Docker port reservations (see [runbook.md](runbook.md)), set `PORT=3100` if port `3000` is unavailable.

---

## 4. Pre-PR Verification Checklist

Run the full verification sequence before committing or opening a pull request:

```sh
npm run typecheck     # tsc --noEmit (strict mode, isolatedModules: true)
npm run lint          # eslint .
npm run check:i18n    # validates TRANSLATIONS key & placeholder parity
npm run test:unit     # Vitest suite (uses CITYFIX_DEV_STORE=1)
npm run build         # production Next.js build
```

For UI, layout, or end-to-end flow changes, also run Playwright:
```sh
npm run test:mockups  # visual baseline comparison
npx playwright test   # full E2E route specs
```

---

## 5. Commit & Spec Workflow Guidelines

- Keep commits focused and descriptive (avoid mixing schema/docs/unrelated refactors where possible).
- Never hand-edit `.specsmd/aidlc/memory-bank/` story completion states or bypass `node .specsmd/aidlc/scripts/bolt-complete.cjs {bolt-id}` when closing a specsmd bolt.
- Update [CHANGELOG.md](docs/CHANGELOG.md) or [finalize.md](finalize.md) when completing tracked deliverables.
