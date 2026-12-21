# CityFix

> **Citizen-powered city issue reporting and tracking.**
> People report broken streetlights, potholes, garbage, waterlogging,
> and open drains with photos and location. The system routes reports
> to the responsible authority, detects duplicate complaints, tracks
> resolution status, and lets citizens see whether and when the issue
> was fixed.

The repository folder is named `SafetyManagement`; the product name is
**CityFix** (see [`docs/idea.md`](docs/idea.md) for the canonical problem
statement). The brand line is a civic-platform promise: *"Make silence
unmaintainable."*

CityFix is a four-role, web-first civic platform built on **Next.js 14
(App Router) + TypeScript strict + Prisma + PostgreSQL 16** with
**MapLibre GL JS** maps and a **Bangla-first / English-secondary**
i18n surface. It ships **38 Next.js App Router pages** across citizen,
dispatcher, field crew, and admin surfaces (grounded in 33 spec'd screens
across 4 UX scenarios), **66 API route handlers**, a platform layer with
audit, concurrency/CAS, cursor pagination, dedup, transitions, push,
rate-limit, structured logging, and `x-request-id` middleware, plus a
Vitest + Playwright suite gating merges.

---

## Table of contents

1. [The problem](#the-problem)
2. [The idea](#the-idea)
3. [The psychological insight](#the-psychological-insight)
4. [Personas](#personas)
5. [What v1 ships](#what-v1-ships)
6. [The four UX scenarios](#the-four-ux-scenarios)
7. [Screenshots](#screenshots)
8. [Tech stack](#tech-stack)
9. [Architecture](#architecture)
10. [Local development](#local-development)
11. [Testing posture](#testing-posture)
12. [Project layout](#project-layout)
13. [Mandated + Forbidden rules](#mandated--forbidden-rules)
14. [Construction loop](#construction-loop)
15. [Shipped state](#shipped-state)
16. [License](#license)

---

## The problem

> In large cities, people regularly encounter broken streetlights,
> potholes, open drains, overflowing garbage, damaged roads,
> waterlogging, and other public infrastructure problems. However,
> there is often no simple, centralized way to report these issues,
> track their progress, or know whether they have actually been
> resolved.
>
> Reports are scattered across phone calls, social media, messaging
> apps, and different government channels. This makes it difficult for
> citizens to know where to report a problem, who is responsible, and
> when it will be fixed.

— *Source: [`docs/idea.md`](docs/idea.md) (2026-09-18)*

## The idea

> CityFix would provide a single platform where citizens can report
> city problems with photos and locations, while authorities can verify,
> prioritize, assign, and track them through to resolution.

CityFix turns the scattered flow of *report → forward → forget* into a
structured, observable pipeline where every submitted report produces
a **status trail** (`Submitted → Routed → In progress → Resolved`),
a **dedup decision** (50 m default radius), and an **audit log** that
both the citizen and the city corporation can read.

## The psychological insight

> **Civic observability is the visibility layer that makes silence
> unmaintainable; trust signals (status trail, push, feel-heard
> feedback) are how observability translates into restored trust.**

— *Source: `.specsmd/aidlc/memory-bank/standards/rules/project.md` → WO-001 intent
framing (2026-10-04)*

The headline finding from the trigger-map workshop is that
CityFix's make-or-break constraint is not citizen acquisition — it
is whether the city corporation's silence becomes visible. Rahim
the Reporter (Persona 02) has a top positive force on a 14-point
scale: **"Feel heard enough to keep hoping"** (FIA 14). The
platform is the proof that his voice lands somewhere; if the status
trail is fast and visible, he returns; if the system is silent, he
reverts to cynicism immediately.

Habib the Handler (Persona 03) carries the matching burden inside
the city corporation — his top negative force is **"Stop being the
place where citizen reports go to die"** (FIA 14). The platform
shrinks his paper-and-phone chaos into a structured queue with an
audit trail he can point to when his supervisor asks *what
happened to this report?*

Both halves of the trust loop must ship in v1. Neither substitutes
for the other.

---

## Personas

CityFix is built around four personas identified during the trigger
map workshops (see `design-artifacts/B-Trigger-Map/` for the full
FIA-scored profiles).

### Rahim — the Reporter *(priority 02, primary citizen)*

> *An office employee in Dhaka, in his late 20s or 30s, who
> commutes the same roads every weekday and lives with his family
> in a neighborhood he knows intimately.*

| | |
|---|---|
| **Role** | Citizen (registered) |
| **Problem** | "I've tried reporting through the system before. The experience was so slow and unproductive that I gave up." |
| **Driving force** | "Feel heard enough to keep hoping" (FIA 14) |
| **Surface** | Mobile web app — Home / City Activity map, 6-step report flow, My Reports detail, push notification |
| **Surface files** | `app/home/`, `app/report/*`, `app/reports/`, `app/reports/[id]/`, `app/feed/` |

### Habib — the Handler *(priority 03, authority dispatcher)*

> *A mid-level desk officer at a Dhaka city corporation ward office,
> handling incoming citizen complaints. He supervises a small team
> that maintains paper registers and forwards complaints to field
> crews.*

| | |
|---|---|
| **Role** | Authority dispatcher (scoped to `(city, ward, department)`) |
| **Problem** | "The paper trail stops at my desk. When a citizen calls back, I often have no good answer." |
| **Driving force** | "See citizen issues actually resolved" (FIA 14) |
| **Surface** | Desktop web app — Daily Queue Dashboard (3-region filter / list / detail), Ticket Detail, Assign-to-Crew, Ward Performance Snapshot |
| **Surface files** | `app/dispatcher/`, `app/dispatcher/tickets/[id]/`, `app/dispatcher/dedup/`, `app/dispatcher/map/` |

### Rashid — the Resolver *(priority 04, field crew)*

> *A field crew member for a Dhaka city corporation. He has practical,
> hands-on expertise — he knows how to fix the thing, even if he
> doesn't always know the formal procedure for reporting it.*

| | |
|---|---|
| **Role** | Field crew (scoped to `(city, ward, department)`) |
| **Problem** | "I've filled out paper job sheets that no one ever reads. I have had supervisors who insisted on documentation that added nothing to my day." |
| **Driving force** | "Get the next job with all the right information" (FIA 15) |
| **Surface** | PWA, mobile-first, outdoor-readable (`.theme-outdoor` for in-progress) — Field App Home, Assignment Detail, In Progress, Before/After Capture, Mark Resolved |
| **Surface files** | `app/crew/`, `app/crew/tickets/[id]/` |

### Aamir — the Administrator *(priority 05, administrative)*

> *A senior officer at a city corporation — likely an IT or systems
> lead — designated to set up and operate the platform for his city.*

| | |
|---|---|
| **Role** | Administrator (WebAuthn-mandatory for all city writes) |
| **Problem** | "Every configuration choice should be discoverable, documented, and reversible. I do not trust magic." |
| **Driving force** | "Land the platform cleanly in his city" (FIA 15) |
| **Surface** | Desktop web app — Cities Overview, City Setup, Departments & Categories, Wards & Boundaries, User Provisioning, Post-Launch Adoption Dashboard, Audit Log |
| **Surface files** | `app/admin/`, `app/admin/cities/`, `app/admin/cities/[id]/`, `app/admin/audit/` |

---

## What v1 ships

- **4 UX scenarios** → **33 spec'd screens** (spec-as-contract pattern;
  see `design-artifacts/C-UX-Scenarios/00-ux-scenarios.md`).
- **38 user-facing routes** (`app/**/page.tsx`) across public, citizen,
  dispatcher, crew, and admin surfaces.
- **66 API route handlers** under `app/api/` (58 OpenAPI paths / 73
  operations in `lib/docs/openapi.json`, interactive Swagger UI at
  `/api/docs`, and liveness probe at `/api/health`).
- **16 Prisma models** under `prisma/schema.prisma` (`City`, `Ward`,
  `Department`, `Crew`, `SlaPolicy`, `Category`, `User`, `OtpCode`,
  `WebAuthnChallenge`, `Session`, `PushSubscription`, `Ticket`,
  `TicketTrailEntry`, `TicketPhoto`, `AuditEntry`, `DedupFlag`) and **8
  migrations** under `prisma/migrations/`.
- **Platform & auth subsystems** under `lib/platform/`, `lib/auth/`,
  `lib/serializers/`, and `middleware.ts` (audit, optimistic-lock
  concurrency/CAS, cursor pagination, dedup, transactions, transitions,
  push, rate-limit, structured logger, `x-request-id` correlation, OTP,
  session, scope guards, and role-aware serializer boundary).
- **Bilingual surface** (Bangla-first, English-secondary) via a
  typed key registry at `lib/i18n/keys.ts` (1,238 registered keys, gated
  by `npm run check:i18n`).
- **4 role dashboards** (HTML + `tokens.css`) under
  `design-artifacts/D-Design-System/01-Visual-Design/mockups/` — one per
  role, rebuilt from the reference images in `ui-design/`.

## The four UX scenarios

The scenario files at `design-artifacts/C-UX-Scenarios/` are the
spec-as-contract artifacts Mimir builds against. The user explicitly
skipped wireframes in favour of a *specs → mockups → Playwright
baselines → build* pipeline.

| # | Scenario | Archetype | Screens | Entry |
|---:|---|---|---:|---|
| 1 | Rahim reports a broken streetlight | Rahim the Reporter (citizen) | 14 | Installs app after seeing it on Facebook; spots broken streetlight on evening commute |
| 2 | Habib runs his ward's morning queue | Habib the Handler (dispatcher) | 7 | Opens admin console at shift start on desktop/tablet |
| 3 | Rashid fixes his first job of the day | Rashid the Resolver (field crew) | 5 | Opens PWA on phone, push notification for new assignment |
| 4 | Aamir sets up Chattogram | Aamir the Administrator (admin) | 7 | Opens Admin Console to onboard city #2 |

### Scenario 1 — Rahim reports a broken streetlight (14 screens)

App Open / Splash → Welcome (first run) → Registration (phone + NID +
password) → Verification (OTP) → Login (returning) → **Home / City
Activity** (map + side panel) → Report: Location Confirm → Report:
Photo Capture (1-3 photos) → Report: Category Pick → Report: Note
(optional) → **Report Submitted** (4-step status trail) → **My
Reports Detail** (before/after photos) → City Activity Feed →
Resolution Notification (push).

**Running it:** see [`docs/running.md`](docs/running.md) for the
full quickstart (in-memory dev store, no Postgres required) plus
production-mode setup, available scripts, dev-login shortcut, API
surface, and troubleshooting.

### Scenario 2 — Habib runs his ward's morning queue (7 screens)

Login (web) → **Daily Queue Dashboard** (3-region filter / list /
detail) → Ticket Detail → Assign to Crew (modal) → Monitor Updates
(live feed, 10-30s polling) → Resolve Confirmation → Ward
Performance Snapshot (end of shift).

### Scenario 3 — Rashid fixes his first job of the day (5 screens)

**Field App Home** (My Assignments + one-shot location refresh) →
Assignment Detail → **Status: In Progress** (full-bleed
`.theme-outdoor` high-contrast theme) → Resolve: Before/After
Capture (1-3 photos) → Confirmation: Mark Resolved.

### Scenario 4 — Aamir sets up Chattogram (7 screens)

Admin Console Login (WebAuthn) → **Cities Overview** → City Setup
(Basic Info) → Departments & Categories → Wards & Boundaries
(GeoJSON editor) → User Provisioning → Post-Launch Adoption
Dashboard.

---

## Screenshots

The Playwright mockup baselines under
`tests-mockups/baselines/01-mockups.spec.ts/` are the committed
visual source-of-truth (gating in CI, tolerance 0.005). The four
role dashboards are embedded below for first-time readers.

### Citizen dashboard — Rahim's home

![Citizen dashboard — Rahim's home](tests-mockups/baselines/01-mockups.spec.ts/01-citizen-dashboard-1440x900.png)

*Deep-navy role rail with a filled active-nav pill, a hero band over a
drawn city skyline carrying the greeting, the blue "Report a Problem"
CTA beside three metric tiles, then the citizen's own recent reports
next to a status-around-you map, and a six-month statistics chart.*

### Dispatcher dashboard — Habib's cockpit

![Dispatcher dashboard — Habib's cockpit](tests-mockups/baselines/01-mockups.spec.ts/02-dispatcher-dashboard-1440x900.png)

*Four split KPI cards with sparklines and trend percentages, the city
map with a shape-and-colour legend and a floating selected-ticket
popup, the recent-report list, a crew-availability donut, quick-action
tiles and a grouped report-trend bar chart.*

### Crew dashboard — Rashid's field surface

![Crew dashboard — Rashid's field surface](tests-mockups/baselines/01-mockups.spec.ts/03-crew-dashboard-1440x900.png)

*The only dashboard with no top bar — the greeting, date chip and bell
share the content column so the chrome stays out of the job list.
Today's jobs with mono `#CF-` codes, a job map with the dashed route to
the next stop, and a focused-job panel with the four-step status trail.*

### Admin dashboard — Aamir's city-wide view

![Admin dashboard — Aamir's city-wide view](tests-mockups/baselines/01-mockups.spec.ts/04-admin-dashboard-1440x900.png)

*The role rail closes with a skyline illustration. Split KPI cards over
the reports trend, the city map with glyph-carrying pins, the recent
report list, a three-series trend line, the crew-activity donut and the
four coloured quick-action tiles.*

---

## Tech stack

### Production dependencies (`package.json → dependencies`)

| Package | Version | Purpose |
|---|---|---|
| `next` | `^14.2.35` | Framework — App Router + Middleware |
| `react` | `^18.3.1` | UI runtime |
| `react-dom` | `^18.3.1` | UI runtime (server + browser) |
| `@prisma/client` | `^5.22.0` | ORM + type generation |
| `@node-rs/argon2` | `^2.0.2` | Argon2id password hashing (OWASP 2024 params) |
| `@phosphor-icons/react` | `^2.1.10` | UI icon registry |
| `otpauth` | `^9.0.0` | TOTP secret / code generation for citizen SMS-OTP |
| `@simplewebauthn/server` | `^10.0.0` | Admin WebAuthn registration + assertion (server) |
| `@simplewebauthn/browser` | `^10.0.0` | Admin WebAuthn registration + assertion (browser) |
| `maplibre-gl` | `^4.7.1` | Map canvas + ward polygon layers for citizen / dispatcher / crew surfaces |
| `recharts` | `^3.10.1` | Dashboard & analytics charts |
| `twilio` | `^4.23.0` | SMS provider (production path; stub in dev) |
| `@aws-sdk/client-s3` / `s3-request-presigner` | `^3.1158.0` | S3 / R2 / MinIO photo blob storage |
| `zod` | `^3.23.8` | Schema validation at every external API boundary |

### Dev dependencies

| Package | Version | Purpose |
|---|---|---|
| `typescript` | `^5.6.0` | TypeScript strict compiler |
| `prisma` | `^5.22.0` | Prisma CLI |
| `tsx` | `^4.23.15` | TypeScript script runner (`prisma/seed.ts`, OpenAPI generator) |
| `tailwindcss` | `^3.4.15` | Utility CSS (token-anchored theme) |
| `autoprefixer` | `^10.4.20` | PostCSS plugin |
| `postcss` | `^8.4.49` | CSS pipeline |
| `cross-env` | `^10.1.0` | Set `CITYFIX_DEV_STORE=1` on `dev:feat` / `dev:store` |
| `eslint` / `eslint-config-next` | `^8.57.1` / `^14.2.33` | Linting (flat config in `eslint.config.mjs`) |
| `prettier` | `^3.9.10` | Code formatting |
| `vitest` | `^2.1.5` | Unit test runner (with `@vitest/coverage-v8`) |
| `@playwright/test` | `^1.63.0` | Visual baselines + E2E / route specs |

### Runtime

- **Node.js 20+ LTS** (`package.json → engines: >=20.0.0`; CI uses Node 22 LTS for `jsdom@30` / `undici` compatibility).

### Pinned architecture decisions (`.specsmd/aidlc/memory-bank/standards/rules/project.md`)

- **Framework**: Next.js 14 (App Router) + TypeScript strict +
  Tailwind v3 + `tokens.css` (design-token source of truth).
- **Map**: MapLibre GL JS + OpenStreetMap raster tiles (dev/demo);
  Mapbox tiles in prod if load justifies. GeoJSON ward polygons
  from the city config endpoint.
- **Push**: Web Push API (VAPID) for v1; service-worker delivery.
  FCM / APNs deferred.
- **Auth**: HTTP-only signed session cookies; four-role model
  (`citizen / dispatcher / crew / admin`); citizen phone + NID +
  password + SMS-OTP; admin WebAuthn mandatory for writes.
- **Data**: PostgreSQL 16 + Prisma (TypeScript types, migrations).
  R2 / MinIO / S3 for blobs. Redis deferred to v1.1.
- **i18n**: Bangla-first, English-secondary; typed key registry at
  `lib/i18n/keys.ts`.

---

## Architecture

CityFix is a **single full-stack Next.js repo**. No separate backend
in v1. The platform layer (`lib/platform/`, `lib/auth/`,
`lib/serializers/`, `lib/db.ts`) is consumed by every page and API
route.

### The four-role model

Decided in Inception (2026-09-18) and pinned in
`.specsmd/aidlc/memory-bank/standards/rules/project.md → Decided`. The four roles
are:

| Role | Surface | Auth | Scope |
|---|---|---|---|
| `citizen` | Mobile web app | Phone + NID + password + SMS-OTP | Own reports + city activity feed |
| `dispatcher` | Desktop web app | Password + OTP (per-city) | `(city, ward, department)` queue |
| `crew` | PWA (mobile-first) | Persistent session | `(city, ward, department)` assignments |
| `admin` | Desktop web app | Password + **WebAuthn mandatory for writes** | Cross-city configuration + audit |

### Platform subsystem table

| Subsystem | Module | PLAT-REQ |
|---|---|---|
| **Audit log** | `lib/platform/audit.ts` (`writeAudit(...)` with before / after JSON) | PLAT-REQ-007 |
| **Concurrency & CAS** | `lib/platform/concurrency.ts`, `lib/platform/transaction.ts` (`runInTransaction`, optimistic `version` compare-and-swap) | — |
| **Cursor pagination** | `lib/platform/cursor.ts` (opaque base64url `(ts, id)` cursors across list routes) | — |
| **Dedup** | `lib/platform/dedup.ts` (haversine + bounding-box pre-filter, 50 m default, `dedupKey` unique constraint backstop) | PLAT-REQ-004 |
| **Logging & tracing** | `lib/platform/logger.ts`, `lib/platform/request-id.ts`, `lib/platform/request-context.ts`, `middleware.ts` (`x-request-id`) | — |
| **Rate limit** | `lib/platform/rate-limit.ts` (token bucket + failure-only login throttle + account lockout) | PLAT-REQ-008 |
| **Transitions** | `lib/platform/transitions.ts` (atomic update + lifecycle timestamps + trail + audit; `InvalidTransitionError`, `ConcurrentTransitionError`) | PLAT-REQ-005 |
| **Push** | `lib/platform/push.ts` (`subscribeUser`, `unsubscribeUser`, `fanOutForTicket`, `sendTicketPush`; wire-call deferred to v1.1) | PLAT-REQ-006 |
| **OTP** | `lib/auth/otp-provider/{types,stub,twilio,index}.ts` (provider abstraction, swappable per env) | PLAT-REQ-002 |
| **Session** | `lib/auth/session.ts` (HTTP-only signed cookies, HMAC-SHA256, 14-day TTL) | PLAT-REQ-002 |
| **Guards** | `lib/auth/guards.ts` (`requireRole`, `requireSameCity`, `requireScope`, `isWithinScope`, `requireWebAuthn` + `ApiError`) | PLAT-REQ-002 |
| **Serializer** | `lib/serializers/ticket.ts` (citizen-facing hides `assignedCrewId`, `internalNote`, staff lifecycle/SLA/priority fields; maps `actorId` → "সিটি কর্পোরেশন"/"City corporation") | PLAT-REQ-001 |

### API surface

66 route handlers under `app/api/` (documented in `lib/docs/openapi.json` and served at `/api/docs`), organised by role:

- **Platform & Docs**: `health` (`GET` liveness + store mode + DB latency), `docs` / `docs/spec` (Swagger UI + OpenAPI 3.1 JSON), `profile` (`GET/PUT`), `cities/[slug]/wards/geojson` (`GET`).
- **Citizen & Public**: `v1/auth/{register,login,verify-otp,send-otp}`, `auth/{logout,status}`, `report/bootstrap` (`GET`), `tickets` (`POST` create with dedup), `tickets/[id]` (`GET`), `tickets/[id]/transition` (`POST`), `tickets/[id]/feedback` (`POST`), `tickets/[id]/photos/[idx]` (`DELETE`), `v1/activity` (`GET` cursor-paged city feed), `v1/activity/public` (`GET` anonymous cursor-paged feed), `v1/push/subscribe` (`POST/DELETE`).
- **Dispatcher**: `v1/dispatcher/queue` (`GET` priority-ordered + cursor-paged), `v1/dispatcher/tickets/[id]` (`GET/PATCH`), `v1/dispatcher/tickets/[id]/{transition,assign-crew,priority}` (`POST/PATCH`), `v1/dispatcher/dedup-flags` (`GET` cursor-paged), `v1/dispatcher/dedup-flags/[id]/{confirm,dismiss}` (`POST`), `v1/dispatcher/map/tickets` (`GET` bbox + cursor-paged), `v1/dispatcher/monitor` (`GET` cursor-paged) + `monitor/ack` (`POST`), `v1/dispatcher/performance` (`GET`), `v1/dispatcher/{crew-for-ward,reassign-options}` (`GET`).
- **Crew**: `v1/crew/tickets` (`GET` open/history + cursor-paged), `v1/crew/tickets/[id]` (`GET`), `v1/crew/tickets/[id]/transition` (`POST`), `v1/crew/tickets/[id]/photos` (`POST` JSON/multipart).
- **Admin**: `v1/admin/cities` (CRUD), `v1/admin/cities/[id]/{categories,departments,wards,users,users/import,adoption,adoption/export}`, `v1/admin/tickets` (`GET`), `v1/admin/tickets/[id]` (`GET`), `v1/admin/audit` (`GET` cursor-paged).
- **WebAuthn**: `auth/webauthn/{register,register/challenge,assertion,revoke,login,step-up}`.
- **Dev (non-prod only)**: `dev/login` (role-shorted session bootstrap), `dev/reset` (reset in-memory dev store), `dev/{bootstrap-admin,issue-session,list-users,promote-admin}`.

### Data model

16 Prisma models under `prisma/schema.prisma` (8 migrations under `prisma/migrations/`):

- `City` — top-level tenant; owns `dedupRadiusMeters`, `defaultLanguage`, `status`.
- `Ward` — belongs to `City`; carries `number` + `polygonGeoJson` (GeoJSON for map overlay).
- `Department` — routing target; belongs to `City`.
- `Crew` — field team (`name`, `nameBn`, optional `departmentId`); belongs to `City`.
- `SlaPolicy` — per-category resolution target (`resolveHours`).
- `Category` — belongs to `Department`; citizen-facing issue class.
- `User` — `role` enum (`citizen / dispatcher / crew / admin`), provisioning columns (`status`, `lastLoginAt`, `disabledAt`, `crewId`), scoped to `(city, ward, department)`.
- `OtpCode` — 6-digit, 5-min TTL, argon2-hashed, attempt-limited.
- `WebAuthnChallenge` — server-side challenge store for admin writes.
- `Session` — server-side record (HTTP-only signed cookie carries the session id; 14-day TTL).
- `PushSubscription` — Web Push (VAPID) endpoint per user.
- `Ticket` — citizen report (`status`, `priority`, `prioritySetAt`, `version`, `dedupKey`, lifecycle timestamps `routedAt`, `firstResponseAt`, `assignedAt`, `startedAt`, `resolvedAt`, `feedback`, `duplicateOfId`, `closeReason`).
- `TicketTrailEntry` — append-only status trail.
- `TicketPhoto` — citizen (`before`) and crew (`after`) photo attachments.
- `DedupFlag` — citizen-declined duplicate reports awaiting dispatcher review.
- `AuditEntry` — append-only audit log; powers `admin/audit`.

### Serializer boundary

Citizen-facing responses always flow through
`lib/serializers/ticket.ts`. Internal fields (`assignedCrewId`,
`internalNote`) are stripped, and `actorId` values are mapped to
human-readable labels ("সিটি কর্পোরেশন" / "City corporation"). The
serializer is the single chokepoint — no citizen-facing API route
returns a raw Prisma result.

---

## Local development

### Quickstart

```sh
# 1. Install dependencies (Node 20 LTS required)
npm install

# 2. Generate the Prisma client
npm run db:generate

# 3. Start the dev server with the in-memory dev store
#    (no Postgres required; resets on restart; use `dev:store` for isolated `.next-store` build dir)
npm run dev:feat
#    → open http://localhost:3000

# 4. Sanity checks
npm run lint           # eslint .
npm run typecheck      # tsc --noEmit (must be clean)
npm run check:i18n     # verify all UI copy keys exist in lib/i18n/keys.ts
npm run test:unit      # vitest run
npm run test:mockups   # Playwright visual baselines
```

### Dev login shortcut (no real OTP required)

In `dev:feat` mode, `GET /api/dev/login?role={citizen|dispatcher|crew|admin}`
boots a session for a seeded user. Useful for Playwright and for
clicking through the four personas without SMS-OTP:

```
GET /api/dev/login?role=citizen
GET /api/dev/login?role=dispatcher
GET /api/dev/login?role=crew
GET /api/dev/login?role=admin
```

`GET /api/dev/reset` wipes the in-memory store and reseeds the Dhaka
template (Dhaka North + Chattogram cities, 54 DNCC wards, 3 departments,
5 categories, 3 crews, SLA policies, and demo personas across all 4 roles).

### Construction Verification Command

The recorded end-to-end verification, per
`.specsmd/aidlc/memory-bank/standards/rules/project.md → Walking Skeleton`:

```sh
npx tsc --noEmit && npm run test:unit && npm run test:mockups && curl -fs http://localhost:3000/
```

This is the canonical pre-Bolt / pre-PR gate.

### Production-mode (Postgres)

For a real run against Postgres:

```sh
# Set DATABASE_URL in .env (or .env.local — both .gitignored)
echo 'DATABASE_URL="postgresql://user:pass@localhost:5432/cityfix"' >> .env

# Apply Prisma migrations (or `npm run db:setup` to migrate + seed)
npm run db:migrate:deploy

# Seed the Dhaka template
npm run db:seed

# Start in production mode
npm run build && npm run start
```

**Hosting target: Vercel (Hobby); production URL
`https://cityfix-bd.vercel.app` (Vercel + Neon Postgres, auto-deploy
on push to `main`).** Full deploy record:
`_progress/operations/cityfix-deployment.md` (URLs, env vars, build
SHAs) + `_progress/operations/vercel-neon-deploy-runbook.md` (the
reproducible how-to). The build output also runs on Cloudflare
Workers (`@cloudflare/next-on-pages`), Railway, or any Node 20 host,
but the production target is Vercel as of v1 launch (2026-10-12).

---

## Testing posture

The project's testing posture is **test-after** (affirmed in
`.specsmd/aidlc/memory-bank/standards/rules/team.md → Testing Posture`) with an
**80% line-coverage floor** on `mvp / enterprise / feature / infra /
classic` scopes (inherited from `.specsmd/aidlc/memory-bank/standards/rules/org.md
→ Testing Posture`).

### Live counts (verified 2026-12-21)

- **153 unit-test files** under `tests/unit/`
- **2,678 unit tests passing** (`npm run test:unit`)
- **46 visual baselines** under `tests-mockups/baselines/` (8 static dashboard mockups under `01-mockups.spec.ts/` + per-route baselines across 17 spec directories; regenerated on CI `ubuntu-latest` via `regenerate-baselines.yml`)
- **44 Playwright spec files** under `tests/`

### Visual regression

Playwright baselines are **gating** in this team. Because Chromium
rasterises Noto Sans Bengali differently on Windows vs. Linux, committed
baselines must be regenerated on `ubuntu-latest` using
`.github/workflows/regenerate-baselines.yml` (never hand-committed from
Windows). Tolerance is **0.01** in `playwright.config.ts` (`0.005` in
`team.md`).

### Commands

| Command | What it runs |
|---|---|
| `npm run dev:feat` / `dev:store` | Next dev server with `CITYFIX_DEV_STORE=1` (`dev:store` uses `.next-store`) |
| `npm run lint` | ESLint (`eslint .`) |
| `npm run typecheck` | `tsc --noEmit` — TypeScript strict compile check |
| `npm run check:i18n` | Validates all `t(...)` keys referenced in `app/` |
| `npm run docs:generate` | Regenerates `lib/docs/openapi.json` from `lib/docs/openapi.ts` |
| `npm run test:unit` | Vitest run — all `tests/unit/**/*.test.{ts,tsx}` |
| `npm run test:unit:coverage` | Vitest run with coverage report |
| `npm run test:mockups` | Playwright run on `tests/01-mockups.spec.ts` — visual baselines |
| `npm run test:update-baselines` | Same as above with `--update-snapshots` (CI `ubuntu-latest` only) |
| `npm run test` | Full Playwright suite (mockups + route/E2E specs) |
| `npm run test:report` | Opens the last Playwright HTML report |
| `node scripts/capture-pages.mjs` | Captures all 38 routes across desktop/mobile & light/dark into `screenshots/` |

---

## Project layout

```
.
├── app/                      # Next.js 14 App Router (38 pages across public/citizen/dispatcher/crew/admin)
│   ├── home/                 # Rahim — Home / City Activity
│   ├── report/               # Rahim — multi-step report flow
│   ├── reports/              # Rahim — My Reports list + detail
│   ├── feed/                 # City activity feed
│   ├── dispatcher/           # Habib — Queue, ticket detail, dedup, map, monitor, performance
│   ├── crew/                 # Rashid — Assignments, activity, map, safety-guide, resolve
│   ├── admin/                # Aamir — Cities, taxonomy, wards, users, adoption, tickets, audit
│   └── api/                  # 66 API route handlers (v1/{auth,dispatcher,crew,admin,push}, health, docs)
├── components/               # Shared React components & UI primitives (`components/ui/`)
├── lib/                      # Service layer + serializers + i18n + auth guards + db switch
│   ├── platform/             # audit, concurrency, cursor, dedup, logger, push, rate-limit, request-id, transaction, transitions
│   ├── auth/                 # password, otp, session, guards, webauthn, otp-provider/
│   ├── docs/                 # openapi.ts + generated openapi.json
│   ├── serializers/          # ticket (role-aware field stripping) + trail
│   ├── i18n/                 # keys.ts (typed key registry) + t()
│   └── db.ts                 # Prisma singleton (HMR-safe) + db-switch.ts + dev-store.ts
├── middleware.ts             # Assigns & echoes x-request-id correlation header
├── prisma/                   # Schema (16 models), 8 migrations, seed + seed-tickets
├── scripts/                  # capture-pages, check-i18n-keys, generate-openapi, container runner, etc.
├── tests/                    # 44 Playwright E2E / route specs
│   └── unit/                 # 153 Vitest unit test files (2,678 tests)
├── tests-mockups/baselines/  # 46 Playwright visual baselines (CI ubuntu-latest)
├── design-artifacts/         # WDS product brief, trigger map, UX scenarios, design system, PRDs
│   ├── A-Product-Brief/      # product-brief.md, content-language.md
│   ├── B-Trigger-Map/        # 4 personas + feature-impact.md (FIA scoring)
│   ├── C-UX-Scenarios/       # 4 scenarios × 33 spec'd screens (spec-as-contract)
│   ├── D-Design-System/      # tokens.css, components.html, mockups/01-04
│   └── E-Development/        # 5 Work Orders + 000-tech-audit.md + 000-PRD.md
├── _progress/                # 00-design-log.md — the design & release log
├── .specsmd/aidlc/memory-bank/ # specsmd intents, units, stories, bolts, standards & rules
├── docs/                     # Documentation hub (docs/README.md), schema, workflows, QA flows, API & audit docs
├── AGENTS.md                 # specsmd workflow & repo rules
├── CONTRIBUTING.md           # Contributor guide, engineering invariants, and pre-PR checks
├── finalize.md               # Finalization tracker (screenshots, E2E, backend richness, UI review, bugs)
├── runbook.md                # Local Windows/Postgres dev runbook & port-conflict notes
└── README.md                 # ← you are here
```

---

## Mandated + Forbidden rules

The team's top rules for new contributors, condensed from
`.specsmd/aidlc/memory-bank/standards/rules/team.md` and
`.specsmd/aidlc/memory-bank/standards/rules/project.md`. Read both files in full
before opening your first PR.

### Mandated

- **ALWAYS** run `npx tsc --noEmit` before declaring a Bolt complete.
- **ALWAYS** run `npm run test:unit` after editing any file under `lib/`.
- **ALWAYS** run `npm run test:mockups` after editing any mockup HTML
  or `tokens.css`.
- **ALWAYS** write audit log entries via `writeAudit(...)` from
  `lib/platform/audit.ts` for any state-changing operation.
- **ALWAYS** use the platform serializer
  `lib/serializers/ticket.ts` when exposing tickets to citizens —
  internal fields must be stripped.
- **ALWAYS** localize user-facing copy through `lib/i18n/keys.ts`;
  `t(key, vars)` is the only way to surface user copy.
- **ALWAYS** commit Bolt work with the Bolt slug as the commit
  message; preserve Bolt history on the source branch.

### Forbidden

- **NEVER** throw exceptions across service-layer boundaries — return
  `Result` types or use the established `ApiError` class from
  `lib/auth/guards.ts`.
- **NEVER** use raw SQL or Prisma client from app routes — always go
  through service functions in `lib/`.
- **NEVER** hard-code user-facing copy in components — always go
  through `t(...)` from `lib/i18n/keys.ts`.
- **NEVER** merge Bolts with failing visual regression tests —
  Playwright baselines are gating.
- **NEVER** hand-edit story files or bypass `node .specsmd/aidlc/scripts/bolt-complete.cjs {bolt-id}` when closing a specsmd bolt (see `AGENTS.md`).
- **NEVER** change the four-role model, WebAuthn-mandatory-for-admin,
  or dedup-not-merge without re-running UX Review + Work Order
  revision.

---

## Construction loop

CityFix is built via the **AI-DLC Construction loop**. Each unit
ships as one **Bolt** — a single commit on `prd-development`
(the project's trunk branch — note: the project's trunk is
`prd-development`, not the org-default `main`; see
`.specsmd/aidlc/memory-bank/standards/rules/team.md → Way of Working`) named by the
Bolt slug.

```
intents (one per Work Order)
  └─ units (the slice of the WO being built)
       └─ bolts (the atomic commits — one bolt = one commit)
            └─ design-log entry (one line per bolt in
               _progress/00-design-log.md)
```

The design log at **`_progress/00-design-log.md`** (alongside
`.specsmd/aidlc/memory-bank/story-index.md`) tracks bolt progress and
architectural decisions. Every Bolt gets one entry, and
`.specsmd/aidlc/memory-bank/` holds the intents, units, stories, bolts,
and project standards.

`AGENTS.md` carries the full agent setup; this README is the project
entry point for human readers.

---

## Shipped state

**Live in production on `https://cityfix-bd.vercel.app`** (Vercel
+ Neon Postgres, auto-deploy on push to `main`).

Per [`.specsmd/aidlc/memory-bank/story-index.md`](.specsmd/aidlc/memory-bank/story-index.md) and [`finalize.md`](finalize.md):
- **Intents 001, 003–008:** Complete (platform foundation, dispatcher queue/map/monitor/performance, field crew app, admin city setup/users/adoption, citizen home & report redesign, citizen resolution visibility, demo UX polish).
- **Intent 002 (Citizen Report Flow):** 16/17 stories complete (`016-push-subscribe` outbound wire call deferred to v1.1).
- **Intent 009 (UI Redesign):** Waves 0–4 complete (12/18 stories `done`); Waves 5–7 (`013`–`018`) remain `draft` in the index while crew/admin surfaces were rebuilt in code.
- **Finalization (`finalize.md`):** §1 (screenshot sweep), §2 (citizen E2E & assertion-gated walkthrough), §4 (backend richness: `/api/health`, `x-request-id`, structured logger, hot-path indexes, ticket lifecycle timestamps, cursor pagination, shared `isWithinScope`, batched N+1s, `dev-store` parity, OpenAPI parity), and §6 (critical bug fixes) are shipped; **§3 UI review/consolidation** and CI visual baseline regeneration on `ubuntu-latest` remain open.

Recent commits on `main`:

| Commit | Title | What shipped |
|---|---|---|
| `3b95006` | `chore(repo): remove superseded scripts, handoff watchdogs, and unused report artifacts` | Cleaned up obsolete root slide/audit scripts, retired watchdog scripts, and one-off diagnostics. |
| `27c93de` | `feat(finalize): complete backend richness, bug fixes, E2E walkthrough, and observability` | Shipped §1/§2/§4/§6 finalization work: health probe, `x-request-id` middleware, structured logger, lifecycle timestamps, cursor pagination, batched queries, `dev-store` parity, and rate-limit/session fixes. |
| `63586f1` | `feat(map): draw the ward mosaic on the staff dashboards` | Added interactive ward polygon layers on dispatcher/crew maps (`54` DNCC wards). |
| `69d07c9` | `feat(dev-store): seed all 54 DNCC wards, not just two` | Full 54-ward Dhaka North dev-store parity. |
| `7d14742` | `fix(v1-readiness): Prisma implementation of getTicketWithTrail` | Earlier v1 launch fix backing `getTicketWithTrail` on Prisma. |

---

## License

Private project; all rights reserved.

### Footnotes

- Canonical problem statement: [`docs/idea.md`](docs/idea.md)
- How to run the project: [`docs/running.md`](docs/running.md)
- Canonical persona profiles: `design-artifacts/B-Trigger-Map/0{2,3,4,5}-persona-*.md`
- Canonical scenario specs: `design-artifacts/C-UX-Scenarios/00-ux-scenarios.md`
- Canonical design tokens: `design-artifacts/D-Design-System/01-Visual-Design/tokens.css`
- Canonical Work Orders: `design-artifacts/E-Development/WO-000..004-*.md`
- Canonical project memory: `.specsmd/aidlc/memory-bank/standards/rules/{org,team,project}.md`
- Per-Bolt progress: `_progress/00-design-log.md`
- Agent setup: `AGENTS.md`
