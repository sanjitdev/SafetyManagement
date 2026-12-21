# CityFix Documentation Index

Use this index to navigate the documentation across the CityFix (`SafetyManagement`) repository.

> **Freshness note:** Documents under **Core & Newly Added Guides** reflect the current repository state (Next.js 16.2, React 19.2, Prisma 6.19, 16 models / 8 migrations, 66 API routes, 38 pages). Historical audit and checkpoint reports from November 2026 are preserved in the **Audits, Decisions & History** section for traceability.

---

## Core & Newly Added Guides

| Document | Audience | Purpose |
|---|---|---|
| [README.md](../README.md) | Everyone | Project overview, roles, tech stack, quickstart, scripts, repo layout, and shipped state |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Developers | Architectural invariants, coding standards, i18n/OpenAPI rules, and pre-PR checks |
| [PRODUCT.md](../PRODUCT.md) | Product / Design | Product purpose, users, brand commitments, and UX/accessibility constraints |
| [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) | Backend / DBA | All 16 Prisma models, 4 enums, indexes, 8 migrations, GeoJSON boundaries, and seeded personas |
| [DOMAIN_WORKFLOWS.md](DOMAIN_WORKFLOWS.md) | Engineers / QA | Ticket state machine, SLA countdown math, ward auto-routing, dedup, crew capacity, and PII rules |
| [QA_USER_FLOWS.md](QA_USER_FLOWS.md) | QA / Reviewers | Seeded demo accounts and step-by-step full-flow walkthroughs across all 4 roles |
| [runbook.md](../runbook.md) | Local Dev (Windows) | Local Postgres checks, port binding quirks (`PORT=3100`), and quick-recovery commands |

---

## Operations, API & Testing

| Document | Purpose | Notes |
|---|---|---|
| [API_DOCUMENTATION.md](API_DOCUMENTATION.md) | Human-readable API guide (auth, errors, route groups) | Live spec is typed in `lib/docs/openapi.ts` and served at `GET /api/docs` |
| [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md) | Vercel + Neon Postgres deployment, env vars, S3/R2 & Twilio setup | See [`.env.example`](../.env.example) for current variable annotations |
| [running.md](running.md) | Running frontend + backend locally in dev-store vs Postgres mode | Explains `.next` vs `.next-store` concurrent dev servers |
| [ARCHITECTURE.md](ARCHITECTURE.md) | System layering, `lib/` module map, and data-flow architecture | Pair with [DOMAIN_WORKFLOWS.md](DOMAIN_WORKFLOWS.md) for current details |
| [TESTING_REPORT.md](TESTING_REPORT.md) | Test strategy, Vitest concurrency & WebAuthn suites, and Playwright setup | Live counts: 153 Vitest files / 2,678 tests, 44 Playwright specs, 46 baselines |

---

## Project Planning & Progress

| Document | Purpose |
|---|---|
| [finalize.md](../finalize.md) | Active completion checklist (§§0–6: deployment, E2E verification, UI polish, backend richness, cleanup) |
| [_progress/00-design-log.md](../_progress/00-design-log.md) | Chronological engineering & design decision log |
| [_progress/v2-roadmap.md](../_progress/v2-roadmap.md) | Post-v1 roadmap items (live Web Push wire call, PostGIS, multi-city scale) |
| [_progress/operations/](../_progress/operations/route-map.md) | Deployment runbooks, route maps, credentials, and UI audit logs |
| [.specsmd/aidlc/memory-bank/story-index.md](../.specsmd/aidlc/memory-bank/story-index.md) | Canonical specsmd status across Intents 001–009 |

---

## Audits, Decisions & History (Point-in-Time Snapshots)

| Document | Scope |
|---|---|
| [CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md](CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md) | Race condition analysis (`version` compare-and-swap, `dedupKey`, lifecycle timestamps) |
| [SECURITY_AUDIT.md](SECURITY_AUDIT.md) | Auth, session cookie HMAC, OTP throttling, WebAuthn replay/step-up, and photo URL checks |
| [PROJECT_AUDIT.md](PROJECT_AUDIT.md) | Codebase health, coverage, and module boundary audit |
| [PRODUCTION_READINESS_CHECKLIST.md](PRODUCTION_READINESS_CHECKLIST.md) | Go/no-go checklist and production blockers |
| [production-readiness-check.md](production-readiness-check.md) | Detailed verification pass against production criteria |
| [role-experience-report.md](role-experience-report.md) | Walkthrough and UX review per persona |
| [KNOWN_ISSUES.md](KNOWN_ISSUES.md) | Recorded quirks, fixed issues, and deferred v1.1 items |
| [CHANGELOG.md](CHANGELOG.md) | Historical change log |
| [idea.md](idea.md) | Original CityFix concept note |
| [adr/ADR-007-admin-write-webauthn.md](adr/ADR-007-admin-write-webauthn.md) | Architecture Decision Record: mandatory WebAuthn on admin writes |
| [adr/ADR-016-monitor-read-marker.md](adr/ADR-016-monitor-read-marker.md) | Architecture Decision Record: dispatcher monitor acknowledgement marker |
| [AGENTS.md](../AGENTS.md) | Instructions and memory-bank rules for AI coding agents |
