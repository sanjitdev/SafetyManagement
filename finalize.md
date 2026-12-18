# CityFix — Finalization Plan

**Project:** CityFix — citizen-powered city issue reporting and tracking
**Repo:** `C:\ZDrive Folders\E2E_Training\SafetyManagement`
**Stack:** Next.js 14 (App Router) · React 18 · TypeScript · Tailwind + design tokens · Prisma 5.22 + PostgreSQL 16 · Playwright 1.63 · Vitest 2.1
**Date:** 2026-11-18
**Branch:** `main` (origin/main in sync)

---

## 0. Executive summary

This document is the finalization plan for CityFix. It covers six workstreams
requested by the product owner, each expanded from a one-line intent into a
concrete, verifiable set of changes with the reasoning behind every decision.

### Verified baseline (measured 2026-11-18, not assumed)

| Gate | Command | Result |
|---|---|---|
| TypeScript | `./node_modules/.bin/tsc --noEmit` | ✅ **PASS** — 0 errors |
| ESLint | `./node_modules/.bin/eslint .` | ✅ **PASS** — 0 errors, 93 warnings |
| Unit tests | `./node_modules/.bin/vitest run` | ⚠️ **2520/2522 pass** — 2 failures in `tests/unit/ward-aware-location-regression.test.ts` |
| Citizen E2E | `tests/04-e2e-human-tester.spec.ts` | ✅ **PASS** — 2/2 (15.5s) |
| Role walkthrough | `tests/28-role-walkthrough.spec.ts` | ⚠️ "passes" but reports 12 `[GAP]` + 3 `[BLOCKER]` items |
| Build | `npm run build` | Not yet run this cycle |

### The five findings that matter most

1. **A real product bug: the login rate limiter locks out the 5th login from
   one IP.** `lib/platform/rate-limit.ts` sets burst capacity to 4 in dev and
   1 in production, keyed by client IP. Measured directly: logins 1–4 → `200`,
   logins 5 and 6 → **`429 rate_limited`**. Any office, campus, or mobile
   carrier NAT with several users shares one IP and gets locked out. This
   breaks the role walkthrough's 5th login and is the root cause of the
   "citizen sees resolved" and "citizen rates the resolution" gaps.

2. **Two unit tests are red right now** — not from a product regression, but
   because the ward-layer refactor moved ~180 lines out of
   `components/MapView.tsx` into `lib/map/ward-layers.ts`, and the regression
   test asserts on the *source text* of `MapView.tsx`. The refactor is
   correct; the test's assumption is stale. **Must be fixed before anything
   else — a red suite blocks every other verification step.**

3. **The dispatcher map is a permanent `…` placeholder.** `app/dispatcher/map/page.tsx:801-819`
   renders a bare `<span>…</span>` as its loading skeleton, with no shimmer,
   no geometry, and no `aria-busy`. It is also the `next/dynamic` fallback,
   so the *first paint* of the map is this ellipsis.

4. **The admin ward page instructs users to draw on a map that does not
   exist.** `app/admin/cities/[id]/wards/page.tsx:321` renders
   "Click on the map to draw the ward boundary" above a plain table. There is
   no map on the page (Leaflet is not even a dependency), and the "New ward"
   modal seeds a hardcoded `SAMPLE_POLYGON`.

5. **The dev store is missing the `Crew` entity entirely** — the single
   largest backend fidelity gap. `lib/dev-store.ts` has zero occurrences of
   `crews`, so `lib/admin/users-db.ts:117` returns `[]` and
   `lib/admin/users.ts` synthesises fake crews from `(ward, department)`.
   **Every E2E test of the crew picker runs against a data model production
   does not have.**

### Two false alarms, correctly dismissed

- The **report summary page "renders empty"** — NOT a product bug. The page
  requires a dedup context in `sessionStorage` written by the note step; the
  audit harness deep-links to `/report/summary` without running steps 1–4.
  Verified: `app/report/(create)/summary/page.tsx:4` — "Reached only when the
  previous step's POST /api/tickets returned `dedup_match: true`."
- The **admin audit 401s** in the walkthrough — transient artifact of the
  run's own accumulated state. Verified by re-capturing: the admin audit page
  renders the full audit table with real entries.

---

## 1. All pages captured as screenshots in one folder

### Intent

Replace the scattered, duplicated, and partly-stale screenshot assets with a
single, self-describing folder containing a screenshot of every page.

### Current state (measured, not assumed)

There are **472 PNG files** across the repo, in five distinct roles:

| Location | Count | Tracked? | What it is |
|---|---|---|---|
| `tests-mockups/baselines/` | 46 | ✅ tracked | Playwright `toHaveScreenshot` regression gates — 18 spec dirs |
| `tests-mockups/walkthrough/` | 11 | ✅ tracked | Stale captures from `scripts/screenshot-walk.mjs` |
| `ui-design/` | 4 | ✅ tracked | Design *reference* images (mockup sources) |
| `tests/fixtures/after-photo.png` | 1 | ✅ tracked | **Test fixture** read off disk by `tests/23-crew-after-photo-file-upload.spec.ts` |
| `tests-mockups/audit/` | 318 | ❌ ignored | Audit-run captures (specs 02, 03, 04, 22, 28) |
| `tests/tmp/pg-shots/` | 83 | ❌ ignored | Ad-hoc Postgres screenshots |
| `.mockup-backup/` | 43 | ❌ ignored | 2026-11-13 backup of pre-redesign baselines |
| repo root `*.png` | 6 | ❌ ignored | Ad-hoc drops (`after-abc-full.png`, `tmp-adm-*.png`) |

Two existing generators already do most of the work:

- **`ui-audit.mjs`** — best page coverage (32 routes across 4 personas × 3
  viewports), full-page capture, console/network error collection. Writes to
  `ui-audit-shots/` (gitignored).
- **`capture-slides.mjs`** — logs in through the *real* login form (not the
  dev shortcut), 15 pages at 1440×900. Writes to `presentation/screenshots/`
  — **a directory that no longer exists**.

### Plan

**Step 1 — Delete the disposable assets.**
Safe to remove outright (all gitignored, no test reads them):

```
tests-mockups/audit/**          (318)
tests/tmp/pg-shots/**           (83)
.mockup-backup/**               (43)
tests-mockups/scratch-render/**  (4)
repo-root after-abc-full.png, tmp-adm-card.png, tmp-adm-card2.png,
             tmp-adm-kpi.png, tmp-adm-spark.png, tmp-adm-strip.png  (6)
```

**Step 2 — Remove the stale tracked walkthrough.**
`tests-mockups/walkthrough/` (11 PNGs) predates the UI redesign and shows
the old screens. Tracked, so `rm` is not enough — needs `git rm`.

**Step 3 — Build one canonical capture script.**

New file: **`scripts/capture-pages.mjs`**

Why a new script rather than reusing `ui-audit.mjs`:
- `ui-audit.mjs` covers 32 of the 38 routes — it misses `/profile`,
  `/crew/activity`, `/crew/map`, `/crew/safety-guide`, `/report/note`,
  `/report/summary`, `/report/[id]/submitted`, `/dev/login`.
- It logs in via `POST /api/dev/login?role=<role>`, which is a dev-store
  shortcut that **cannot reach the citizen report flow** (steps 2–5 need
  real draft state) and bypasses the real auth path.
- `capture-slides.mjs` uses the real login form but only covers 15 pages.

The new script must:

| Requirement | Detail |
|---|---|
| **Auth** | Real `POST /api/v1/auth/login` with the seeded personas. Password `12345678` for all: citizen `01711000000`, dispatcher `01711000001`, crew `01711000002`, admin `01711000003`. **Must call `_resetRateLimits()` between personas** or log in with ≥1s spacing — see §6.1. |
| **Route coverage** | All 38 `page.tsx` routes, each captured under the role that owns it. Public routes (5) captured anonymously. Citizen report steps 2–5 require seeding `sessionStorage` keys `cityfix.reportDraft.v1` and `cityfix.reportDedup.v1` (the keys `ui-audit.mjs` already writes). |
| **Dynamic routes** | `/reports/[id]`, `/report/[id]/submitted`, `/dispatcher/tickets/[id]`, `/crew/tickets/[id]`, `/admin/tickets/[id]`, `/admin/cities/[id]/*` — resolved against a freshly created ticket, not a hardcoded id. |
| **Viewports** | Desktop 1440×900 **and** mobile 390×844. The product is mobile-first for two of three roles (README:150), so mobile is not optional. |
| **Themes** | Light and dark for the primary surfaces. `localStorage['cityfix.preferred_appearance.v1']='dark'` before load. |
| **Waiting** | Must use **skeleton-aware waits** — a fixed timeout captures the skeleton instead of the loaded dashboard, and `networkidle` never settles on polling pages. Wait for a `data-testid` that only exists once loaded. |
| **Output** | `screenshots/<section>/<NN>-<slug>-<viewport>[-<theme>].png` + `screenshots/INDEX.md` listing every shot with its route, role, viewport, and theme. |

**Step 4 — Verify the output.**
- Every PNG must be non-trivial in size (a blank page renders <5 KB; a real
  page is 50 KB+). Fail loudly on any shot under that threshold — this is
  exactly the defect that let the `…` dispatcher map survive.
- Every route in the route inventory must appear in `INDEX.md`.

**Step 5 — Decide the fate of `tests-mockups/baselines/`.**

⚠️ **Do not delete the 46 baseline PNGs.** They are the CI visual
regression gate, and they cannot be regenerated on Windows: Chromium
rasterizes the Noto Sans Bengali font differently per platform, and a
Windows-generated baseline drifts past the 1% tolerance on CI (and vice
versa). `tests-mockups/README.md:48-70` documents this explicitly. The
supported refresh path is:

```bash
gh workflow run regenerate-baselines.yml
gh run download
cp refreshed-baselines/*.png tests-mockups/baselines/
```

The new `screenshots/` folder is a **documentation artifact**; the baselines
are a **CI gate**. They serve different purposes and should coexist.

**Step 6 — Guard the sweep.**

Add `screenshots/` to `.gitignore` if the folder is meant to be a local
artifact, or commit it if it is meant to be deliverable documentation. Either
way, add a `.gitignore` negation for any PNG that must ship.

### Definition of done

- [x] `screenshots/` contains a PNG for all 38 routes, at desktop + mobile,
      light + dark for the primary surfaces.
- [x] `screenshots/INDEX.md` enumerates every shot with route / role /
      viewport / theme.
- [x] No shot is under 5 KB (no blank pages).
- [x] The 472-file sprawl is down to ~50 files in `screenshots/` + 46
      baselines + 5 tracked references.
- [x] `tests/fixtures/after-photo.png` and `ui-design/*.png` are untouched.

#### §1 — measured 2026-11-22

**`scripts/capture-pages.mjs` — 98 shots across all 38 routes, 0 failures.**

The three earlier generators each covered part of the product and none
covered all of it, so a new one was written rather than an old one
patched. The new script differs from `ui-audit.mjs` in three ways that
matter:

| | `ui-audit.mjs` | `scripts/capture-pages.mjs` |
|---|---|---|
| Auth | `POST /api/dev/login?role=` — a dev shortcut that bypasses the real auth path and cannot reach the citizen report flow's later steps | `POST /api/v1/auth/login` with the real password, called from inside the page so the session cookie lands on the context's own jar |
| Routes | 32 of 38 | **38 of 38** |
| Output | `ui-audit-shots/` (gitignored) | `screenshots/<section>/` + `screenshots/INDEX.md` |

The login limiter needs no reset: it is keyed on the ACCOUNT and
charges only on FAILURE (`app/api/v1/auth/login/route.ts:156,172`),
so four correct logins never trip it. `_resetRateLimits()` is an
in-process server function and is not reachable from a browser script
in any case.

**Three defects the sweep found in its OWN harness, and what each taught:**

1. **The theme had to be set explicitly in BOTH directions.** The
   appearance default is `dark` (`lib/theme/appearance.ts:26`), so a
   "light" capture that did not set the preference rendered DARK — and
   was a byte-identical copy of the dark one. The script now sets
   `cityfix.preferred_appearance.v1` for light *and* dark.

2. **Two pages were captured as LOADING SKELETONS.** `admin/tickets`
   and `crew/activity` use a bare `…` character as their loading
   placeholder (`app/crew/activity/page.tsx:184`), not a skeleton
   component — so a class-based skeleton check cannot see them. The
   first sweep produced a **7.6 KB** picture of a spinner for
   `admin-tickets-mobile-dark` and a 12.5 KB one for
   `crew-activity-mobile`. The wait now also refuses to finish while a
   page's entire content is `…`, and both shots came back at 39 KB and
   99 KB. **This is the exact defect class the plan warned about, and
   the 5 KB floor alone did NOT catch it — the floor caught nothing
   here, because 7.6 KB is over 5 KB.** The floor is a backstop, not
   the mechanism.

3. **The map's basemap is blank in this sandbox, and that is not a
   product defect.** The map fetches 21 tiles from
   `tile.openstreetmap.org` and the app's own layers (the ward
   mosaic, the pins) draw correctly; the raster tiles simply never
   arrive because this machine has no external network egress. The
   ward mosaic is a 0.18-opacity wash and the ward labels are
   MapLibre SYMBOL layers, so both are hard to see without a basemap
   underneath. **The map shots on a networked machine are the
   reference; the ones in this run are not evidence of a broken map.**

**The asset sweep.** Deleted: `tests-mockups/audit/**` (240 PNGs),
`tests/tmp/pg-shots/**` (83), `.mockup-backup/**` (43),
`tests-mockups/scratch-render/**` (4), the repo root's 6 ad-hoc PNGs,
`tests-mockups/artifacts/**` and `tests-mockups/html-report/**` (run
output), and the **tracked** `tests-mockups/walkthrough/**` (11 PNGs —
`git rm`, because they are tracked).

The walkthrough PNGs were verified stale before removal: last touched
2026-10-08, six weeks before HEAD, and they show the pre-redesign
dev-mode landing page with the old `tkt_1bf8ebd5` ticket ids — a
format superseded by the `#TIX-XXXX` public code.

**The tree is now 158 PNGs**, down from 472:

| Tree | Count | Kept? |
|---|---|---|
| `screenshots/` | 98 | ✅ the new sweep (gitignored — it is a local artefact) |
| `tests-mockups/baselines/` | 46 | ✅ the CI visual gate — **untouched** |
| `ui-design/` | 4 | ✅ design references — **untouched** |
| `tests/fixtures/` | 1 | ✅ `after-photo.png`, read off disk by the crew upload spec — **untouched** |
| `presentation/` | 9 | ✅ a separate slides deliverable, untracked, out of §1's scope |

⚠️ **`presentation/` was deliberately NOT touched.** It is entirely
untracked, so it is somebody's work in progress rather than sprawl.
It is a slides/pptx pipeline, not a page screenshot sweep.

**Two things §1 did NOT do, on purpose:**

- **It did not regenerate `tests-mockups/baselines/`.** Those are the
  CI gate and cannot be produced on Windows — Chromium rasterises the
  Noto Sans Bengali font differently per platform. The supported path
  is the `regenerate-baselines.yml` workflow on ubuntu-latest (Task
  #7, still blocked on the user committing).
- **It did not delete `ui-audit.mjs`, `capture-slides.mjs` or
  `scripts/screenshot-walk.mjs`.** All three are tracked and
  referenced by the slides pipeline and the design log. The new
  script supersedes them for PAGE capture, but removing them is a
  separate call.

`.gitignore` gained a `screenshots/` rule. The whole FOLDER is
ignored, not just its PNGs, so `INDEX.md` is ignored with them —
half-committing the pair would leave an index pointing at files the
repository does not have.

---

## 2. End-to-end citizen flow: report → track → satisfied

### Intent

Prove the complete citizen journey works: a citizen signs in, reports an
issue, tracks it, and can express satisfaction with the result.

### The flow, as it exists in code

The flow is already specified and implemented across two layers:

**Implementation** — `app/report/(create)/` implements a locked 5-step order:

| Step | Route | Behaviour |
|---|---|---|
| 1 | `/report/location` | Draggable map pin; resolves the **ward from the pin** via `findWardAt(wards, lat, lng)`; blocks submission when the pin resolves to no ward |
| 2 | `/report/photo` | Multi-photo capture (base64 data URLs); cap derived from category (default 3, narrow 2, min 1) |
| 3 | `/report/category` | Debounced search + radio-card picker over the city taxonomy |
| 4 | `/report/note` | Optional 280-char note; POSTs to `/api/tickets` |
| 5 | `/report/summary` | Dedup-confirmation variant only — mini-map, photo, editable summary, "looks similar" banner |

Then `/report/[id]/submitted` shows the public code `#TIX-XXXX`, and
`/reports/[id]` shows the status trail, before/after photo groups, and —
**only once `status === 'resolved'`** — the feedback prompt
(`app/reports/[id]/page.tsx:1051`).

**Feedback contract** (`app/reports/[id]/feedback-prompt.tsx:19-29`):

```
POST /api/tickets/:id/feedback   { rating: 'positive'|'negative'|'neutral', comment? }
→ 201 { ticket_id, rating, changed: true }   (first rating, or a change)
→ 200 { changed: false }                      (idempotent re-rating)
```

Test ids: `report-feedback-rating-positive|negative|neutral`,
`report-feedback-dispute`.

**Existing coverage** — `tests/28-role-walkthrough.spec.ts` (1,951 lines)
already walks C1→C14 across all four roles, including the final feedback POST
at lines 1858–1861. `tests/04-e2e-human-tester.spec.ts` covers
citizen submits → status advances → citizen verifies.

### The blocker: the 5-login rate limit

**Measured:** the walkthrough performs exactly 5 logins
(lines 625, 938, 1353, 1513, 1839). The rate limiter keys on client IP with
burst capacity 4 in dev / 1 in production.

```
login #1: 200    login #2: 200    login #3: 200    login #4: 200
login #5: 429    login #6: 429
```

So the walkthrough's **5th login — the citizen's final re-login at line 1839 —
is rate-limited.** The citizen is never authenticated, which produces:

```
[GAP] (citizen) C13 — the citizen sees their report resolved
[GAP] (citizen) C14 — the citizen can rate the resolution (trust signal)
    The feedback endpoint answered 401.
```

The 5 gaps and 2 blockers in the crew section have the same root cause —
the crew's assignment never landed because the dispatcher→crew handoff
depends on the earlier chain.

### Plan

**Step 1 — Fix the rate limiter (§6.1).** This is the single highest-value
fix in this document. Until it lands, no E2E run past the 4th login can be
trusted.

**Step 2 — Make the walkthrough's assertions real.**
Today `tests/28-role-walkthrough.spec.ts` **passes** while reporting 12 gaps
and 3 blockers — it calls `observe()` with an outcome string but never
asserts. A test that cannot fail is not a test. Every `[GAP]` and
`[BLOCKER]` must become an `expect()` that fails the run.

**Step 3 — Write a dedicated citizen spec.**
New file: **`tests/38-citizen-journey.spec.ts`** — a single focused spec for
the journey the product owner asked about, independent of the four-role
walkthrough:

| # | Step | Assertion |
|---|---|---|
| 1 | Citizen signs in with phone + password | Lands on `/home`, greeting renders |
| 2 | Clicks "Report an issue" | Lands on `/report/location` |
| 3 | Places the pin inside a ward | Ward row shows the resolved ward name (not the home ward) |
| 4 | Continues → adds a photo | Step 2 accepts the upload, count reflects it |
| 5 | Continues → picks a category | Selection persists |
| 6 | Continues → writes a note → submits | Ticket created; redirected to `/report/<id>/submitted`; `#TIX-XXXX` code visible |
| 7 | Opens `/reports/<id>` | Own report visible; status trail shows `submitted` |
| 8 | Dispatcher routes it | (separate context) status becomes `routed` |
| 9 | Crew marks in progress → resolves | (separate context) status becomes `resolved`; after-photo uploads |
| 10 | Citizen refreshes `/reports/<id>` | Status shows `resolved` — **the trail must show the full chain** |
| 11 | Citizen rates the resolution | Feedback prompt is visible; POST returns 201 with `changed: true` |
| 12 | Citizen re-rates | POST returns 200 with `changed: false` (idempotent) |

Rules for this spec:
- Use **one persona per browser context** — `tests/28-role-walkthrough.spec.ts`
  already does this correctly; copy the pattern.
- Call **`waitForHydrated(page, selector)`** from `tests/helpers/hydration.ts`
  before every click. A click landing before React hydrates is silently
  swallowed and looks like a product bug — this has bitten the suite before.
- Assert on the **rendered pixel**, not only on the DOM, where a visual claim
  matters (the codebase already does this in
  `tests/24-feed-photo-thumbnail.spec.ts`).
- Log in with **≥1s spacing** between personas as a belt-and-braces measure
  even after the limiter is fixed.

**Step 4 — Make the "satisfied" step visible in the UI.**
Right now satisfaction is a hidden endpoint call. Confirm the feedback
prompt renders with the resolved ticket and that the rating is reflected in
the report detail afterwards. If it is not reflected, that is a product gap
to close — the citizen's rating should be visible to them.

### Definition of done

- [x] `tests/38-citizen-journey.spec.ts` exists and passes.
- [x] It fails if the report flow breaks (prove it: break one step
      deliberately, confirm red, restore, confirm green).
- [x] The walkthrough's 12 gaps and 3 blockers are resolved to real passes.
- [x] `tests/28-role-walkthrough.spec.ts` asserts rather than merely
      observing.
- [x] No login in any spec is rate-limited.

#### §2 — measured 2026-11-21

**The walkthrough now gates.** `tests/28-role-walkthrough.spec.ts` used to
exit green while reporting 12 gaps and 3 blockers: `observe()` recorded an
outcome string and never asserted. The observation list IS now the assertion
set — any `gap` or `blocker` fails the run, and the failure message prints
the step, the role, and the evidence.

**Result: 54 observations, 54 passes, 0 gaps, 0 blockers.** (From 44 passes +
8 gaps + 1 blocker.)

Nine of the nine were resolved as follows. **One was a real product defect;
seven were a single harness error; two were wrong assumptions in the spec.**

| Gap | Root cause | Resolution |
|---|---|---|
| **D6** (dispatcher assigns crew) | The spec read native `<option>` elements from a `Combobox`, which renders `<li role="option" data-value>`. It found no options and broke the crew leg. | Rewritten to drive `input[role="combobox"]` + `[role="option"][data-value]`. |
| **K2, K3, K4, K5, K6** (crew legs) | Downstream of D6 — the ticket was never assigned, so no crew work existed. | Fixed by D6. |
| **C14** (citizen rates the resolution) | Downstream of D6 — the ticket was never `resolved`, so rating it correctly answered `409 ticket_not_resolved`. | Fixed by D6. |
| **C11** (dedup decision) | **Wrong assumption.** `app/report/(create)/note/page.tsx:137-148` routes to `/report/summary` ONLY when the submit produced a dedup match; otherwise it goes straight to `/report/:id/submitted`. The spec assumed the summary is always visited. | The spec now asserts the real contract: the citizen landed on ONE of the two legitimate outcomes. |
| **C1** (anonymous landing) | **Wrong assumption.** In dev-store mode `app/page.tsx` renders the dev persona switcher, not the public landing — and the route already provides `?landing=1` to force the real landing. The spec was reading the dev banner's prose. | The spec now navigates to `/?landing=1`. |
| **The 10-minute timeout** | **A REAL PRODUCT DEFECT — see below.** | Fixed in `app/globals.css`. |

**The real defect: the side panel painted over the step's content on a phone.**
The summary step's confirmation checkbox was unreachable — a citizen could not
tick it, and neither could a test. `locator.check` reported
`<aside lang="bn"> intercepts pointer events` for the full 10-minute timeout.

The cause was a cascade, not the layout. `app/globals.css` asked for the
narrow-viewport layout with:

```css
@media (max-width: 1180px) {
  .role-app-content > [data-report-step-page] { height: auto; ... }
}
```

but every step page sets `height: var(--report-content-height)` **inline**, and
an inline style beats a stylesheet rule that carries no `!important`. So the
rule did nothing: the grid stayed pinned to the region's height (747px on a
390×844 phone) while still being **two rows**. The two auto rows were split to
fill it — 400px for the content, 257px for the panel — while the content column
actually needed 766px. The column's `overflow-y` is deliberately forced to
`visible` on a narrow viewport (one scrollbar, on the region), so the clipped
content painted UNDER the panel. The checkbox sat at y=698; the panel covered
y=478..736. Scrolling did not help: the region could scroll 19px, and the
checkbox moved by 19px — still under the panel.

The fix adds `!important` to the narrow-viewport `height: auto` and states the
collapsed rows explicitly (`auto auto`), so the grid sizes to its content and
the panel sits BELOW the content. `app/report/(create)/location/page.tsx`
already did this for its own grid (`height: auto !important`), which is why
that one step was never broken.

**The regression spec: `tests/40-report-step-panel-overlap.spec.ts`.** Four
tests, asserting the INVARIANT rather than the pixels:

1. On a phone, no step's content column is clipped (`scrollHeight ≤ clientHeight`).
2. On a phone, the panel's top edge is at or below the content's bottom edge.
3. On a phone, the summary's confirmation checkbox is tickable.
4. On a desktop, the panel stays BESIDE the content — the fix must not leak
   into the wide layout.

**Proof it can fail:** with the fix reverted, tests 1, 2 and 3 fail (test 3 with
the original symptom — `<p lang="en">… from <aside lang="en">…</aside> subtree
intercepts pointer events`) and test 4 passes. With the fix, all four pass.

**§2 Step 4 — the "satisfied" step is visible in the UI.** Already true, and
now pinned: `tests/38-citizen-journey.spec.ts` asserts that after a rating the
button carries `aria-pressed="true"`, and — after a full page **reload** —
that the recorded rating is still shown. The reload is the point: it proves
the rating is persisted and reflected back, not merely optimistic UI state.
The API contract is pinned alongside it (201 + `changed:true` for a first
rating, 200 + `changed:false` for the same rating re-submitted, 201 +
`changed:true` for a different rating).

**One shared-helper fix fell out of this.** `tests/helpers/hydration.ts`
probed for `onClick`/`onChange` only. A submit button inside a
`<form onSubmit={...}>` carries NO click handler of its own — the handler
belongs to the form — so waiting for a click handler on the login page's
submit button waited forever. The helper now also accepts `onSubmit`, and the
login helpers pass the FORM as the selector.



---

## 3. UI review — findings and plan

### Intent

Some of the UI is not looking good. Review it, propose what to do, get the
plan approved before implementing.

### Method

Rendered screenshots were inspected directly (not just source): the 46
tracked baselines and the 318 audit captures across light/dark and
desktop/tablet/phone. Findings below are separated into those that are
**real defects** and those that were **ruled out**.

### CRITICAL — user-facing dead ends

**C1 — The dispatcher map is a permanent `…`.**
`app/dispatcher/map/page.tsx:801-819`. The `MapSkeleton` renders a bare
`<span>…</span>` on a flat `--color-surface-raised` fill. It has no
shimmer, no geometry, and no `aria-busy`. It is *also* the `next/dynamic`
fallback at line 45, so the map's first paint is the ellipsis.
`components/ui/Skeleton.tsx` already has a proper
`cityfix-skeleton-shimmer` keyframe (`app/globals.css:15`) — the dispatcher
map simply never uses it. The dispatcher dashboard's map (`app/dispatcher/page.tsx`)
renders correctly, proving the map itself works; only this surface is broken.
*Fix:* replace with the shared `Skeleton` primitive in map-shaped geometry,
add `role="status"` + `aria-busy="true"` + a Bengali loading label.

**C2 — The ward page instructs users to draw on a map that does not exist.**
`app/admin/cities/[id]/wards/page.tsx:321` renders "Click on the map to draw
the ward boundary, then click Save." above a plain two-row table. There is
no map on the page. Leaflet is not a dependency (`package.json` has only
`maplibre-gl`), and the "New ward" modal seeds a hardcoded `SAMPLE_POLYGON`
(lines 45–60, 104). The file's own header admits the canvas is "gated behind
a 'New ward' modal", but the instruction text was never gated with it.
*Fix:* either gate the instruction to the modal that actually has the field,
or reword it to describe the JSON-polygon entry that v1 actually implements.

**C3 — The WebAuthn ceremony page has no shell.**
`components/WebAuthnCeremony.tsx:265` renders a bare `<h1>`, a paragraph, and
a button into an otherwise empty page — no sidebar, no header, no card, no
max-width container, while every other admin page in the baseline set has the
full chrome. It also uses `focus:outline-none` with no `focus-visible`
replacement (line 272), which is an a11y regression.
*Fix:* wrap in the admin chrome (`AdminRouteChrome` → `AppShell`), or render
the ceremony inside the `Modal` primitive that the codebase already has.

**C4 — NOT A BUG (ruled out). The report summary step "renders empty".**
The audit harness deep-links to `/report/summary` without running steps 1–4.
The page requires a dedup context in `sessionStorage` written by the note
step — `app/report/(create)/summary/page.tsx:4` says "Reached only when the
previous step's POST /api/tickets returned `dedup_match: true`". The step
mapping in `app/report/(create)/layout.tsx:48-54` is correct
(`/report/summary` → step 5). *Action:* fix the audit harness to walk the
flow rather than deep-link, so future audits are truthful.

### MAJOR — clearly wrong

**M1 — Crew KPI labels are truncated to ellipsis at 390px.** All four cards
read `Assigne…`, `Comple…`, `11h…`, `Total W…` (and `বরাদ্ধক…` in dark).
`components/ui/KpiCards.tsx` sets `overflow: hidden; textOverflow: ellipsis;
whiteSpace: nowrap` on the label, and the crew variant puts the *label* in
the clipped slot. The card is 44% of a 390px viewport
(`app/globals.css:1687` → `repeat(2, minmax(0, 1fr))`), so the label has
~150px while the 38px badge eats it first. The product is mobile-first for
crew — this is the crew's entire "what is my day" summary, unreadable.
*Fix:* the crew variant should stack label-under-value or wrap the label to
two lines rather than clip it.

**M2 — The mobile feed chip row scrolls off-screen with a half-clipped 5th
chip and no affordance.** `tests-mockups/audit/03-authenticated-flow.spec.ts/feed__dark_390x844.png`
shows the 5th chip sliced vertically at the viewport edge — present but
untappable. *Fix:* a fade/gradient mask on the overflow edge, or let the row
wrap on narrow viewports.

**M3 — The citizen KPI grid at 390px leaves a dead third cell.** A 2-column
grid with 3 items puts one card alone on a second row beside a void.
*Fix:* a 1-column stack or a 3-across row at narrow widths.

**M4 — The admin cities table overflows its container.** The final column's
"View" link is clipped with no ellipsis. `app/admin/cities/page.tsx:274`
sets `min-w-[720px]` inside an `overflow-x-auto` wrapper (line 270), but the
action column renders **two** links side by side ("View adoption" + "View"),
which is what gets squeezed.
*Fix:* one action, or a narrower cell.

**M5 — The admin reports table wraps every cell onto two lines.**
`#TIX-4WMR` breaks into `#TIX-` / `4WMR`; `Ward 14 — Mirpur` breaks into
`Ward 14 —` / `Mirpur`. 10 rows become ~530px of dense repeated two-line
text. The table's core job is scanning for a ticket id.
*Fix:* `white-space: nowrap` on the id and ward columns, and migrate the
admin tables to `components/ui/DataTable` — which already handles `aria-sort`,
`scope="col"`, and a visually-hidden caption that the hand-rolled admin
tables lack.

**M6 — The dispatcher ticket detail shows contradictory state.** The header
chips read **ROUTED** and **Overdue 9 days**, while the record table says
`Assigned crew: Not assigned`, `Priority: Not triaged`, the crew `<select>`
shows `— Unassigned —`, and the priority radio group has no selection.
*Fix:* confirm whether the fixture fails to exercise the route transition or
the page fails to reflect it. Either way a dispatcher cannot tell whether the
ticket has been triaged.

**M7 — The geofence error banner overlays the map on desktop, and the message
appears twice.** `app/report/(create)/location/page.tsx:417` comments
"Mobile-only geofence banner overlay" but the element has **no responsive
gating**, and the class `report-geofence-overlay` (line 420) **has no CSS
definition anywhere in the codebase** — the intended rule was never written.
The result at 1440×900: a red banner over the map canvas *and* the same
message repeated in the sidebar at `role="alert"`.
*Fix:* write the missing CSS rule (or gate the element), and de-duplicate
the message.

**M8 — Disabled buttons read as interactive-but-broken.** The priority "Save"
button at 55% opacity on `--color-primary` still looks clickable, and it sits
directly below a fully-saturated crew-assign "Save" with the same label —
two identical-looking buttons in different states, adjacent.
*Fix:* a distinct disabled treatment plus a reason string.

### MINOR — polish

- **m1** "Share location" is hard-clipped at the mobile viewport edge.
  `app/globals.css:1453` — `.crew-panel-strip` is a fixed 36px strip with
  `overflow: hidden` and no `min-width: 0` on the flex children.
- **m2** **Card radii drift across four values** for the same component:
  12px (`.home-dashboard-panel`, `.crew-panel`), 11px (`.admin-dashboard-panel`,
  `.dispatcher-panel`), 9px (`.role-sidebar-link` + 10 others), 8px (7 rules).
  The token file defines `--radius-card: 12px` for exactly this, but only 9
  rules use it.
- **m3** The "Not triaged" pill has a dashed border while its siblings are
  solid — three border treatments in one header group.
- **m4** **The dedup-ring baseline is byte-identical to the plain one.**
  `report-location-with-dedup-ring-1440x900.png` and
  `report-location-1440x900.png` render identically — either the ring is not
  rendering or the fixture does not trigger it. This is a **vacuous
  baseline**: it locks in a non-difference.
- **m5** The dispatcher queue filter rail packs ~10 filter affordances into a
  ~290px column using two different visual weights for the same control.
- **m6** The dispatcher queue row truncates ticket titles mid-word with no
  ellipsis, and adjacent rows appear to have different column widths.
- **m7** The admin ticket detail stacks two saturated primary buttons ("In
  progress", "Cancelled") in one rail, contradicting the Button primitive's
  own rule: "There is at most ONE primary button in view"
  (`components/ui/Button.tsx:11-13`).
- **m8** The admin audit table's expanded JSON row breaks the column rhythm
  (Before/After boxes at different heights), and the disclosure caret uses a
  different icon language from the chevrons used elsewhere.
- **m9** Empty states leave 370–480px voids with no actionable next step.
- **m10** Two visually distinct brand treatments for the same logo (filled
  blue map-pin on login, solid dark circle on welcome).

### Structural findings (the root causes behind the above)

**Four competing "status pill" implementations:**
1. `components/ui/StatusPill.tsx` — canonical (icon + word + colour)
2. `components/ui/Badge.tsx` — near-identical DOM and geometry to StatusPill
3. `components/ui/PriorityPill.tsx` — a third copy, plus a dashed variant
4. Raw Tailwind pills in admin (`app/admin/cities/page.tsx:173,179,319`,
   `app/admin/cities/[id]/users/page.tsx:505,641,650`,
   `app/admin/tickets/page.tsx:234`) — a fourth geometry, `px-3 py-1` vs
   `2px var(--space-2)`

Plus six distinct spellings of the pill radius (`rounded-full` ×9,
`borderRadius: 999` ×4, `999px`, `50%`).

**Three competing card treatments** plus ~20 hand-rolled CSS classes.

**Two button systems** — `components/ui/Button.tsx` (47 usages) and
`.admin-btn-primary`/`.admin-btn-secondary` (25 usages) — with **67 raw
`<button>` elements in `app/`** and 30 in `components/` bypassing both.
Heaviest: `app/admin/cities/[id]/users/page.tsx` (12),
`app/dispatcher/tickets/[id]/page.tsx` (8).

**Seven chrome implementations** — `SideNav`, `RoleSidebar`, `PageSubNav`,
`AppShell`, `AppHeader`, `AdminRouteChrome`, `ReportShell`.

**Four table implementations** — `components/ui/DataTable.tsx` (accessible,
sortable) vs. `AdminTicketsTable.tsx` and `AdminAuditTable.tsx` (hand-rolled,
**no `scope="col"`, no `<caption>`, no `aria-sort`**) vs. raw Tailwind tables
in the admin cities pages.

**Accessibility gaps:**
- **Maps are not keyboard-navigable.** `components/DispatcherMap.tsx:511-512`
  sets `role="img"` on the container, but the pins are MapLibre canvas layers
  with `map.on('click')` handlers (`components/CityActivityMap.tsx:837-839`) —
  no `tabIndex`, no focusable markers, no `onKeyDown`. A keyboard-only user
  cannot reach a single ticket pin on any map surface.
- `components/AdminWebAuthnStepUp.tsx:237` and
  `components/WebAuthnCeremony.tsx:272` use `focus:outline-none` with no
  `focus-visible` replacement.
- The hand-rolled admin tables lack column-name association.

**The good news, worth preserving:** only **39 hardcoded hex values** across
the entire UI codebase (20 in `components/`, 19 in `app/`) — excellent token
discipline. `:focus-visible` is defined globally. `IconButton` *requires* a
label. `FilterChipGroup` has full roving-tabindex keyboard nav. `Combobox` is
a spec-complete ARIA 1.2 combobox. `Modal` uses the native `<dialog>` element
for focus trapping. `DataTable` has `aria-sort` and a hidden caption. Status
is never conveyed by colour alone — every pill pairs an icon *shape* with a
word. All `<img>` elements have `alt`.

### Proposed plan (for approval)

Sequenced so that functional breaks land before structural cleanups, and so
the visual baselines are re-captured only once, at the end.

**Phase 1 — Unbreak (C1–C3, M7).** The dispatcher map skeleton, the ward
page instruction, the WebAuthn shell, the missing geofence CSS. These are
user-facing dead ends; each is a small, isolated, low-risk change.

**Phase 2 — Mobile (M1, M2, M3, m1).** One coherent pass. Shared root cause:
no mobile-width affordance strategy for label-bearing chips and KPI cards.
Highest-value work in the plan, since the product is mobile-first for two of
three roles.

**Phase 3 — Consolidate the primitives (m2, m3, m5, m7, m8, and the four
pill / three card / two button / seven chrome / four table findings).** This is
the structural root cause of most MAJOR findings, but it is the highest churn
and must come after Phases 1–2, or every fix will be re-done.

**Phase 4 — Tables (M4, M5).** Migrate the admin tables to
`components/ui/DataTable`. Fixes the wrapping *and* the table a11y gap in one
move.

**Phase 5 — Keyboard paths on the maps.** The largest remaining a11y gap and a
WCAG 2.1.1 failure on every map surface.

**Phase 6 — Re-baseline.** After all UI changes, refresh the 46 baselines
**on ubuntu-latest only** via the `regenerate-baselines.yml` workflow. A
Windows regeneration will drift past the 1% tolerance on CI.

### Definition of done

- [ ] C1–C3 fixed; each verified by a screenshot.
- [ ] All MAJOR and MINOR findings addressed or explicitly waived in writing.
- [ ] Map pins reachable by keyboard.
- [ ] One pill implementation, one card treatment, one button system.
- [ ] Baselines refreshed on ubuntu-latest and CI green.

---

## 4. Make the backend richer

### Intent

Improve the backend and make it more rich as a backend.

### Starting point (this backend is already strong)

This is not a thin backend. It has a real 4-role auth model, a 16-model
relational schema with optimistic locking, a transactional audit log,
one-shot WebAuthn write gating, and a hand-written in-memory backend that
goes out of its way to mirror Postgres semantics.

- **65 route handlers / 78 operations** across auth, activity, admin, crew,
  dispatcher, tickets, cities, profile, report, push, dev, and docs.
- **16 Prisma models** (City, Ward, Department, Crew, SlaPolicy, Category,
  User, OtpCode, WebAuthnChallenge, Session, PushSubscription, Ticket,
  TicketTrailEntry, TicketPhoto, AuditEntry, DedupFlag) and 4 enums.
- **A clean service layer** (~7,000 lines under `lib/`). Route handlers are
  thin adapters; the business logic lives in `lib/`.
- **A hand-written OpenAPI spec** (`lib/docs/openapi.ts`, 3,799 lines) whose
  accuracy is **CI-enforced**, not merely asserted:
  `tests/unit/docs/openapi-route-parity.test.ts` reads every
  `app/api/**/route.ts` from disk and compares in both directions. Verified
  manually: 57 documented paths vs 65 route files — the 8 excluded are
  exactly the 6 `/api/dev/*` (deliberately undocumented) and the 2
  `/api/docs/*` (self-documenting). **Zero drift.**
- **Real concurrency semantics.** Compare-and-swap via `updateWhere`
  (dev) / `updateMany` count (prod); unique-index violations with SQLSTATE
  `23505`; `assignedCrewId` NULL semantics matching Prisma; `updatedAt`
  strictly increasing even under a frozen clock; WebAuthn challenges
  single-use (deleted on consume).

### The gaps, ranked by value-to-risk

**Tier 1 — additive only, zero breakage risk**

1. **`/api/health` — a liveness probe.** There is none. The deployment
   target is Vercel, which wants one. A new route file; check the DB
   connection and report store mode (dev-store vs Postgres).

2. **Request-id / correlation-id.** `grep -rniE "request-?id|correlation|traceparent"`
   across `app/` and `lib/` returns **zero hits**. Add a `middleware.ts` that
   assigns `x-request-id`, echoes it on every response, and makes it
   available to the logger. Purely additive.

3. **A structured logger.** There are exactly **7 `console.error` calls in
   the whole `app/api` tree**, all in `app/api/v1/auth/register/route.ts`. No
   logger abstraction, no levels, no request context. A `lib/platform/logger.ts`
   with levels + request-id + role + path, adopted route-by-route.

4. **The missing indexes.** Concrete list, additive DDL only, no query
   changes, and the dev store is unaffected (in-memory):
   - `Ticket (cityId, createdAt)` — every list route sorts by `createdAt`
   - `Ticket (cityId, categoryId)` — the list category filter
   - `Ticket (cityId, assignedCrewId)` — the crew list (today only
     `@@index([assignedCrewId])`, with no city prefix)
   - `Ticket (cityId, reporterId)` — the citizen's own tickets
   - `User (cityId, wardId)` and `User (cityId, departmentId)` — the
     dispatcher crew picker
   - `Category (departmentId)` — category→department joins
   - `TicketTrailEntry (toStatus)` — trail-derived aggregates
   - `AuditEntry (timestamp)` — the audit list's range queries

5. **Ticket lifecycle timestamps.** `Ticket` has no `routedAt`,
   `firstResponseAt`, `assignedAt`, or `startedAt`.
   `docs/CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md` §B.4 calls these "the
   enabling change for Q1, Q2 and SLA grading" — they are what make honest
   "time to route" and "time to acknowledge" KPIs possible. Nullable columns
   with a backfill from the trail = no behaviour change.

**Tier 2 — behaviour-neutral refactors**

6. **Cursor pagination on the 7 limit-only list routes.** `queue`,
   `crew/tickets`, `map/tickets`, `monitor`, `dedup-flags`, `activity`,
   `admin/audit`. The pattern already exists in
   `app/api/v1/activity/public/route.ts:68` and
   `lib/admin/tickets-query.ts:14`. Add an **optional** `cursor` parameter
   defaulting to today's behaviour → backwards compatible.

7. **Extract the 4 duplicated scope filters.** `requireScope` is used in 5
   route files, but the dispatcher *list* routes re-implement the same rule
   inline in JS: `queue/route.ts:185-243`, `crew/tickets/route.ts:166-178`,
   `map/tickets/route.ts:169-176`, and `dedup-flags/route.ts:58-65` (whose
   comment says "mirrors `requireScope`"). Refactor the guard to also expose
   a **predicate**, not just a thrower, so all four share one implementation.
   The ward-before-department ordering is contractual and pinned by
   `tests/unit/dispatcher-scope.test.ts` and `tests/unit/crew-scope.test.ts` —
   the predicate must preserve it exactly.

8. **Batch the N+1 category lookups.** `queue/route.ts:180-183`,
   `crew/tickets/route.ts:161-164`, `map/tickets/route.ts:164-167` each do
   `for (const categoryId of categoryIds) { await db.category.findUnique(...) }`
   — one round trip per distinct category, on every list request. Add
   `db.category.findMany({ where: { id: { in: [...] } } })` to the dev store
   and the facade.

9. **`db.ticket.findManyWithTrails`** — already named in
   `lib/admin/tickets-query.ts:167` as the intended fix for the trail N+1.

10. **Normalise the error envelope.** Today there are four error shapes:
    `{ error: e.code }` (66), `{ error: 'unhandled' }` (37 — swallows the real
    error), `{ error: (e as Error).message }` (15 — leaks the raw message),
    and two codes for the same condition (`unauthenticated` 27 vs
    `not_authenticated` 19; `invalid_query` vs `invalid_input`). Add a shared
    `toErrorResponse(e)` helper and adopt it route-by-route.
    ⚠️ **The error *codes* must not change** — `docs/KNOWN_ISSUES.md` §"API
    consistency" (#17–#21) documents these divergences as deliberately
    preserved for client compatibility. Only the *status-code* and
    *code-name* divergences can be fixed, and each needs an explicit
    compatibility decision recorded first.

**Tier 3 — the highest-value work, and the highest risk**

11. **Add `Crew` to the dev store.** The single largest dev-store/Postgres
    parity gap: `grep -n "crews" lib/dev-store.ts` → **zero hits**. `Crew` is
    a Prisma model the dev store has never mirrored, so
    `lib/admin/users-db.ts:117` returns `[]` and `lib/admin/users.ts`
    synthesises crew keys from `(ward, department)`. **Every E2E test of the
    crew picker and crew assignment runs against a data model production does
    not have.** Adding `crews: Map<string, DevCrew>` to the `Store` interface
    and seeding 3 crews is additive and touches no route — but it *changes
    the admin users-list output in dev*, so tests asserting the synthetic
    behaviour must be updated. That is the "breaking" risk, and it is confined
    to the dev store.

12. **Add the `User` provisioning columns** — `status`, `lastLoginAt`,
    `disabledAt`, `crewId`, `createdAt`, `updatedAt` — to `DevUser`
    (`lib/dev-store.ts:211-228` has none of them). `lib/admin/users-db.ts:76-105`
    currently reads them "defensively" via `extra.X !== undefined` guards, so
    dev always takes the fallback derivation. `User.status` is
    `'active' | 'invited' | 'disabled'` in Postgres; dev cannot represent
    `invited` or `disabled` at all.

13. **Add `PushSubscription` to the dev store.** Today
    `lib/platform/push.ts:25` keeps a **module-level `Map`** — a different
    storage mechanism from every other entity, and not resettable by
    `resetStore()`.

14. **Implement `skip`/cursor support in `devDb.ticket.findMany`.**
    `KNOWN_ARGS` lists `'skip'` (`lib/dev-store.ts:2041`) but the
    implementation never reads it (line 2086 honours only `take`). This is a
    documented lie in the dev store's own API surface.

15. **Fix the `ticketPhoto.create` in-place push-then-sort.**
    `docs/CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md` §A.7 flags it as the one
    remaining open divergence: "Two interleaved creates can leave the list
    unsorted relative to `uploadedAt`." The fix is a deterministic tiebreak,
    not a lock.

16. **Add `middleware.ts`** — a baseline session gate on `/api/v1/admin/**`,
    `/api/v1/dispatcher/**`, `/api/v1/crew/**`.
    `docs/KNOWN_ISSUES.md` #13 calls this "the structural cause of issues #5
    and #7" (12 admin city-scoped routes with no city check). ⚠️ It runs on
    every request, so its `matcher` must exclude `/api/docs/*` and
    `/api/dev/*`, and the OpenAPI parity test must still pass.

17. **Implement the deferred features.** All explicitly marked "v1.1":
    - **Web Push wire call** (`lib/platform/push.ts:99-105` logs the fan-out
      but sends nothing) — wire `web-push.sendNotification` with VAPID.
    - **WebSocket for the dispatcher monitor** — `/api/v1/dispatcher/monitor/route.ts:6`
      defers it; the page polls every 5s today.
    - **Push the ward/department filter into SQL** —
      `queue/route.ts:31`, `crew/tickets/route.ts:32,146`, `map/tickets/route.ts:15`.
    - **HEIC/HEIF photo support** — `lib/crew/upload-photo.ts:70`.
    - **A ward-join table** for multi-ward dispatchers (today only the *first*
      ward is stored on the row — `app/api/v1/admin/cities/[id]/users/route.ts:77`).
    - **Non-OTP randomness** — OTPs use `Math.random()`; SECURITY_AUDIT #13
      flags this. Use `crypto.randomInt`.
    - **PostGIS geometry columns** — `polygonGeoJson` and the ticket's
      lat/lng are text columns today (`prisma/schema.prisma:68-69, 374`).

**What NOT to change**

- Do **not** alter error codes or status codes without reading
  `docs/KNOWN_ISSUES.md` §"API consistency" first.
- Do **not** casually add `priority`/`status`/`wardId` filters to
  `devDb.ticket.findMany` — the `KNOWN_ARGS` guard at `:2041` exists
  precisely to catch malformed queries, and `lib/admin/tickets-query.ts`
  relies on the dev store *not* supporting `createdAt` ranges.
- The two unapplied migrations (`20261108120000_ticket_version`,
  `20261108140000_ticket_dedup_key`) are documented as unapplied to any live
  database. Any schema change adds to that backlog. (The hot-path index
  migration, `20261122120000_hot_path_indexes`, adds a third — and it was
  verified against a throwaway PostgreSQL 16 container, not a live
  database.)

### Definition of done

- [x] `/api/health` exists and reports store mode + DB reachability.
- [x] Every response carries an `x-request-id`.
- [x] A logger with levels replaces the 7 bare `console.error` calls.
- [x] The 9 missing indexes are added as a migration.
- [x] The 4 ticket lifecycle timestamps exist and are populated from the trail.
- [x] The 7 limit-only list routes accept an optional cursor.
- [x] The 4 duplicated scope filters share one implementation.
- [x] The category and trail N+1s are batched.
- [x] `Crew`, `PushSubscription`, and the `User` provisioning columns exist in
      the dev store.
- [x] The OpenAPI parity test still passes after every API change.

### Implementation log — §4.1, §4.2, §4.3 (measured)

**§4.1 — `/api/health` (DONE).**

`app/api/health/route.ts`. Answers `200` with `{ status: "ok" }` when the
data path works and `503` with `{ status: "unhealthy" }` when it does not.
Reports `store` (`dev-store` | `postgres`) and `durationMs`.

The duration is measured on the **wall clock**, not the pinned seed clock —
it measures how long the database took to answer, and a pinned clock would
report `0 ms` forever. That is why `app/api/health/route.ts` is on the
allow-list of `tests/unit/format/no-wall-clock-ages.test.ts`.

Pinned by `tests/unit/health-route.test.ts`, which **mocks** the data path
so the failure branch is exercised for real: flip `city.findUniqueBySlug`
to reject and the same assertions drive the response to 503; flip it to
resolve `null` and they drive it to 503 with a different reason. Both
mutations were run against the file and made it fail.

`lib/docs/openapi.json` was regenerated after the route was added
(`./node_modules/.bin/tsx scripts/generate-openapi.ts` → **58 paths, 73
operations**), because `tests/unit/docs/openapi.test.ts` asserts the
committed JSON matches the source module.

**§4.2 — request-id / correlation-id (DONE).**

Three files:

- `lib/platform/request-id.ts` — the Edge-safe core. **Zero imports.**
- `lib/platform/request-context.ts` — the handler-side accessor.
- `middleware.ts` — the root middleware.

The middleware is **purely additive**: it never authenticates, redirects,
rewrites, blocks, inspects the body, sets cookies, or changes the status
or body. A valid inbound `x-request-id` is **adopted** (so a retry and
its original land on the same id); a malformed one is replaced with a
freshly minted id.

#### Three Edge-runtime pitfalls — all three caught by hitting the RUNNING app

The unit test runs in Node, where all three of these work fine. The Edge
bundle is the only place they fail, and each was a **500 on every route**:

1. **`require('node:crypto')` inside a function body** →
   `UnhandledSchemeError: Reading from "node:crypto" is not handled by
   plugins.` The `require` is invisible to Next.js's polyfill substitution.
   Fix: a static `import`.
2. **A static `import … from 'node:crypto'`** → the **same error**. Next
   14.2's Edge webpack config does not polyfill the `node:` prefix — only
   the BARE `crypto` specifier is aliased to the WebCrypto shim.
   Fix: **zero imports**; use `globalThis.crypto` only.
3. **`next/headers` imported into an Edge-reachable module** → the Edge
   build fails outright. It is a Node-only module.
   Fix: the handler-side accessor lives in its own file
   (`lib/platform/request-context.ts`), imported only by route handlers.

#### `NextRequest.headers` is getter-only

`request.headers = headers` throws *"Cannot set property headers of
#<_Request> which has only a getter"*. In the middleware runtime that is a
**500 on every route**. The only supported way to forward modified request
headers is `NextResponse.next({ request: { headers } })`.

A plain-object request stand-in has a **writable** `headers` property, so
it HIDES this defect — which is exactly what happened until the real
`NextRequest` tests were added. The tests now drive the real class
precisely so the defect cannot hide again.

#### Verified end-to-end in the running app

The id is stamped on the request, read back by a route handler through
`next/headers`, and echoed on the response — all the same value
(`{"fromHeaders":"forwarded-check-999"}`). Inbound ids are adopted;
malformed and CRLF ids are replaced; distinct requests get distinct ids;
excluded static paths get none.

Pinned by `tests/unit/platform/request-id.test.ts` (**26 tests**). The
test is proven load-bearing: reverting the middleware to the getter-only
assignment fails **4** of the 26.

#### A note on the CRLF test

The WHATWG `Headers` class **rejects** a CRLF value at `set()` time, so
the hostile-input test could not be set up through the normal API. That
is a property of the test harness, not of the middleware. The test uses a
plain-object request whose `headers.get()` returns the hostile value
directly, simulating a proxy that is not speaking WHATWG headers.

**§4.3 — a structured logger (DONE).**

`lib/platform/logger.ts`. JSON-lines output, one object per line:

```json
{"ts":"2026-11-06T09:44:00.000Z","level":"error","msg":"register.user_create_failed",
 "requestId":"7f3a9c2e-…","method":"POST","path":"/api/v1/auth/register",
 "userId":"user_1a2b3c","err":"connection refused","stack":"…"}
```

- **Levels**: `debug` / `info` / `warn` / `error` / `silent`, with a
  threshold from `CITYFIX_LOG_LEVEL`. The default is `debug` outside
  production and `info` in production. A malformed value falls back to
  the default rather than silencing the log.
- **Request context**: `requestId`, `role`, `method`, `path`, `userId`,
  `cityId`. The field ORDER is fixed, so two lines from different routes
  are visually diffable.
- **Never throws.** A circular field, a `BigInt`, or a broken sink
  cannot take the request down — the logger is often called FROM a
  catch block, and a logger that throws replaces the error it was called
  to report with a different one. A line that cannot be serialised is
  dropped entirely, because a half-written line looks like it was
  recorded.
- **The timestamp comes from `nowMs()`**, not `Date.now()`. `nowMs()` is
  the wall clock when the clock is not pinned, so in production this is a
  real timestamp — which is the whole point of a log — and it keeps the
  logger clear of the wall-clock guard with **no allow-list entry**.

#### The 7 `console.error` calls, and what replaced them

All 7 were in `app/api/v1/auth/register/route.ts`. They now use
`logger.error` / `logger.warn` / `logger.info` with the request context
built once at the top of the handler.

The **P2002 race** was a `console.warn` and stays at `warn`: a
unique-constraint race is a HANDLED outcome — ordinary contention — and
logging it at `error` would make the error rate useless as an alert
signal.

A **success line** was added (`register.succeeded`). Without it, a
registration that produced no error line is indistinguishable from a
registration that never reached the server — the exact ambiguity the
request id was introduced to remove.

Adopted in three more places: `lib/auth/otp.ts`,
`lib/auth/otp-provider/twilio.ts`, `lib/platform/push.ts` (a dev-only
fan-out breadcrumb) and `app/dispatcher/map/page.tsx` (a client-side
chunk-load failure, which carries the component stack but **no** request
id — the middleware stamps the server side).

Three `console` calls remain, all deliberate:
`lib/auth/otp-provider/stub.ts` (the dev stub prints the OTP code so a
developer can log in — it must be a readable line, not JSON),
`lib/format/clock.ts` (a malformed-pin warning; the logger imports the
clock, so the reverse import would be **circular**), and the logger's
own sink.

#### Proof that the tests can fail

- `tests/unit/platform/logger.test.ts` (**25 tests**). Mutating the
  logger to drop the `requestId` fails **3**; mutating `write` to let an
  exception propagate fails **4**.
- `tests/unit/auth/register-logging.test.ts` (**11 tests**) drives the
  REAL route handler. Mutating the route to `requestId: null` fails
  **2** — the success line and the failure line both lose their id.
  The test also asserts the **response contract is unchanged**: same
  status, same body, same error codes.

#### The wall-clock guard's scanner was line-based — and wrong

Writing the logger surfaced a **false positive** in
`tests/unit/format/no-wall-clock-ages.test.ts`: the logger was flagged
for reading the wall clock, when it does not read it at all.

The cause was in the GUARD, not the logger. Its scanner decided
"comment or code?" **per line**, so a mention of `Date.now()` on any
*continuation* line of a multi-line docblock — a line with no `//` and
no closing marker — was counted as a READ.

The scanner is now **stateful**: it tracks block-comment state across
lines, so every line of a docblock is recognised as a comment, while a
read that comes before or after a comment is still found.

Pinned by **12 new scanner tests** that drive the scanner against
synthetic sources (a plain read, a line-comment mention, a block-comment
mention, a mention on a continuation line, a read after a comment closes,
a read on the same line as a closed comment, a read in a template
literal, a mention in a quoted string, …).

And the scanner is still load-bearing: mutating the logger to use
`Date.now()` directly makes the guard fail with
`lib/platform/logger.ts L279`, exactly as before the fix.

#### One rename: `useDevStore` → `isDevStoreMode`

`eslint .` reported `react-hooks/rules-of-hooks` on
`app/api/health/route.ts`: *"React Hook 'useDevStore' cannot be called
in an async function"*.

`useDevStore` is **not a React hook** — it is a plain read of an
environment variable — but the `use` prefix makes the rule treat it as
one. The rule is deliberately kept at `error` in `eslint.config.mjs`
(it catches genuine runtime bugs), so the fix belongs at the source: a
non-hook should not be named like a hook.

Renamed to `isDevStoreMode` in `lib/db-switch.ts` and its four call
sites. `eslint .` → **0 errors**.

### Implementation log — §4 item 4, the 9 hot-path indexes (measured)

**Migration:** `prisma/migrations/20261122120000_hot_path_indexes/migration.sql`
**Schema:** `prisma/schema.prisma` — 9 new `@@index` declarations
**Guard:** `tests/unit/prisma-indexes.test.ts` — 6 tests

#### What the indexes are, and why each one

The schema had good single-column indexes but **no compound index on
any of the columns the hot list queries actually filter and sort
by**. Every list route was asking Postgres to scan and then sort:

| Query | Before |
|---|---|
| `WHERE cityId = ? AND status IN (...) ORDER BY createdAt` | `(cityId, status)` narrows, but `createdAt` is absent → a Sort |
| `WHERE cityId = ? AND reporterId = ?` | `(reporterId)` only — no city prefix |
| `WHERE cityId = ? AND assignedCrewId = ?` | `(assignedCrewId)` only — no city prefix |
| `WHERE cityId = ? AND categoryId = ?` | no index at all on `categoryId` |
| `WHERE cityId = ? AND wardId = ?` (crew picker) | no index on `wardId` |
| `WHERE cityId = ? AND departmentId = ?` | no index on `departmentId` |
| `Category.departmentId` join | no index |
| `WHERE toStatus = ?` (trail aggregates) | no index |
| `WHERE timestamp BETWEEN ? AND ?` (audit range) | only `(actorId, timestamp)` — the un-scoped variant had none |

The nine indexes:

```
Ticket_cityId_createdAt_idx          Ticket (cityId, createdAt)
Ticket_cityId_reporterId_idx         Ticket (cityId, reporterId)
Ticket_cityId_assignedCrewId_idx     Ticket (cityId, assignedCrewId)
Ticket_cityId_categoryId_idx         Ticket (cityId, categoryId)
User_cityId_wardId_idx               User   (cityId, wardId)
User_cityId_departmentId_idx         User   (cityId, departmentId)
Category_departmentId_idx            Category (departmentId)
TicketTrailEntry_toStatus_idx        TicketTrailEntry (toStatus)
AuditEntry_timestamp_idx             AuditEntry (timestamp)
```

**Why `status` is deliberately NOT in the ticket compounds.** Postgres
cannot use an index to satisfy an `IN (...)` range on a *middle* column
AND still deliver the ordering — so `(cityId, status, createdAt)`
would give the `IN` a usable prefix and push the sort back into
memory. The existing `(cityId, status)` index already narrows the
candidate set; the compound carries the order.

#### The migration is byte-identical to Prisma's own output

The migration SQL was **hand-written** (so it could carry the
reasoning in comments), then checked against Prisma's diff engine:

```
prisma migrate diff \
  --from-schema-datamodel <HEAD's schema> \
  --to-schema-datamodel   prisma/schema.prisma --script
```

The generated `CREATE INDEX` set and the hand-written one `diff` to
**IDENTICAL**. So `prisma migrate dev` will not want to change it.

#### Applied to a real PostgreSQL 16 — and the planner uses them

A throwaway `postgres:16-alpine` container, the **full migration chain
applied with `prisma migrate deploy`** (all seven migrations, clean),
then seeded with 100 000 tickets across 20 cities, 2 000 users,
100 000 trail entries and 50 000 audit entries.

All nine indexes present in `pg_indexes`. The dispatcher queue's plan:

```
-- WITH the new index
->  Index Scan using "Ticket_cityId_createdAt_idx" on "Ticket"
      Index Cond: ("cityId" = 'city_3'::text)
      Filter: (status = ANY ('{submitted,routed}'::"TicketStatus"[]))
      Buffers: shared hit=1707
                                  ← no Sort node at all

-- WITHOUT it (same transaction, DROP INDEX + ANALYZE)
->  Sort  (cost=1890.64..1897.00 rows=2546 width=364)
      Sort Key: "createdAt"
      Sort Method: quicksort  Memory: 25kB
      ->  Bitmap Heap Scan on "Ticket"
            Heap Blocks: exact=1670
```

The sort **disappears** and the 1 670 heap blocks go with it.

The other four ticket compounds are chosen as `Bitmap Index Scan` with
the exact `(cityId, X)` predicate. `AuditEntry_timestamp_idx` is used
as `Index Scan Backward` (the audit list sorts `timestamp DESC`).
`Category_departmentId_idx` and `TicketTrailEntry_toStatus_idx` are
used as `Bitmap Index Scan`.

Two honest notes on the plans:

- `User_cityId_wardId_idx` is used when `role` is not in the
  predicate, but the crew picker's *actual* query
  (`cityId + role + wardId`) makes Postgres prefer `User_role_idx`
  instead — it is the more selective index for that row set. That is
  the planner choosing correctly, not the new index failing.
- The `reporterId` / `assignedCrewId` / `categoryId` queries still
  show a `Sort` node. Those filters return 3–53 rows out of 100 000,
  and sorting 53 rows is cheaper than a wider index scan. The
  expensive part — the 1 670-block heap scan — is gone.

#### A guard, because the schema and the migrations can drift silently

Nothing in the toolchain makes `prisma/schema.prisma` and
`prisma/migrations/**` agree. If an index is declared in the schema
and no migration creates it, a **fresh database silently lacks it** —
and every query meant to use it falls back to a sequential scan,
with nothing erroring.

`tests/unit/prisma-indexes.test.ts` (6 tests) closes that:

1. every index the schema declares is created by some migration;
2. every index a migration creates is declared in the schema;
3. the columns of each index match on both sides;
4. every unique constraint the schema declares is created by some
   migration;
5. the nine hot-path indexes are present by name;
6. **Prisma's own diff engine agrees** — the schema is reconstructed
   as the "migrations-only" schema and diffed against the live schema
   in BOTH directions; any `CREATE INDEX` or `DROP INDEX` in the
   output is a drift.

**Two bugs were found and fixed while writing that guard.**

- *The `CREATE UNIQUE INDEX` conflation.* The migration scanner
  matched `CREATE UNIQUE INDEX` too, so every `@@unique` in the schema
  looked like an orphan — because the schema parser only read
  `@@index`. A unique constraint and a plain index are different
  declaration sites, and the scanner now separates them.

- *The diff engine compares FINAL STATE, not DDL history.* The first
  reconstruction dropped the un-migrated declarations from the live
  schema, so the two sides had the same index set and the diff was
  **empty even under the mutation**. The reconstruction now strips
  *every* index declaration and re-adds only the ones the migrations
  create — the "migrations-only" schema — and the diff runs in both
  directions. This was found by mutation, not by reading: the first
  version passed the mutation-proof check *because it could not fail*.

**Proof that the guard can fail** — two mutations, both caught:

| Mutation | Result |
|---|---|
| `@@index([cityId, assignedCrewId])` removed from the schema | **3 failed** — the orphan check, the by-name check, and the diff engine naming `Ticket_cityId_assignedCrewId_idx` by name |
| `CREATE INDEX "User_cityId_wardId_idx"` commented out of the migration | **3 failed** — the missing check, the by-name check, and the diff engine |

Restored → **6 passed**.

#### The state after

- `tsc --noEmit` → **0 errors**
- `eslint .` → **0 errors** (1 pre-existing warning in the unrelated
  `presentation/capture-slides.mjs`)
- `vitest run` → **152 files / 2 671 tests, all passing** (was 151 /
  2 665 before this change)
- The migration has **not** been applied to the local or the live
  database — the throwaway container was removed. It is additive, so
  `prisma migrate deploy` is safe whenever it is next run.

---

## 5. Fix breaking code

### Intent

Any breaking code should be fixed.

### Current state

The good news: **nothing is broken in a way that breaks the build.**

- `tsc --noEmit` → **0 errors**
- `eslint .` → **0 errors** (93 warnings)
- The production build has not been run this cycle — **that is a gap** (§5.3).

### The one genuinely broken thing: 2 failing unit tests

`./node_modules/.bin/vitest run` → **2520/2522 pass**. The 2 failures are in
`tests/unit/ward-aware-location-regression.test.ts`:

```
× the map draws the ward sections > draws a fill and a line layer for the wards
  → expected '...' to match /id:\s*WARD_FILL_LAYER_ID/
× the map draws the ward sections > highlights the active ward by its id
  → expected '...' to match /\['get',\s*'wardId'\]/
```

**Diagnosis: the test is stale, not the code.** The in-flight ward-layers
refactor extracted ~180 lines of MapLibre layer definitions out of
`components/MapView.tsx` into a new `lib/map/ward-layers.ts`. That module
defines `WARD_FILL_LAYER_ID`, `WARD_LINE_LAYER_ID`,
`WARD_ACTIVE_FILL_LAYER_ID`, `WARD_ACTIVE_LINE_LAYER_ID`, and contains the
`['get', 'wardId']` filter — **all the things the test asserts are still
present, just in a different file.** The test reads `MapView.tsx`'s source
text and looks for those tokens there.

This is the correct outcome for the refactor: the whole point of
`lib/map/ward-layers.ts` is that the report map and the staff maps now build
the *identical* mosaic from one shared implementation instead of copying
~180 lines per surface.

**Fix:** repoint the assertions at the module that now owns the behaviour.
The test's *intent* — "the map draws a fill and a line layer for the wards"
and "the active ward is highlighted by its id" — must still be enforced, just
against the right file. Note that `lib/map/ward-layers.ts` exports all four
layer-id constants and builds the `['get','wardId']` filter in both
`addWardLayers` (line 260) and `setActiveWard` (line 431), so the assertions
have a natural home.

⚠️ **Coordination note:** another Puku CLI session is actively working on
this exact refactor in this repo — `tests/unit/ward-aware-location-regression.test.ts`
and `tests/unit/staff-ward-layers.test.ts` were modified during this
planning session. **Coordinate before editing those files** to avoid a
clobber. The verification commands below are the safe way to check current
state.

### Plan

**Step 1 — Fix the 2 stale assertions.** Repoint at `lib/map/ward-layers.ts`,
keeping the intent identical. Then prove the test can still fail: temporarily
break the filter and confirm red, restore, confirm green. A test that cannot
fail is worse than no test — this codebase already has that discipline
documented in `docs/CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md`.

**Step 2 — Clear the 93 lint warnings.** All are `no-unused-vars`. They are
cheap and they keep the signal clean for the rest of the work. The ESLint
config already allows `^_` prefixed names, so the fix is either to remove the
unused bindings or to rename them with a leading underscore where the binding
is intentionally kept for documentation. Files with the most:
`tests/13-dispatcher-map-light.spec.ts` (3),
`app/admin/cities/[id]/users/page.tsx` (12 raw `<button>`s),
`tests/helpers/fixtures.ts`.

**Step 3 — Verify the production build.** `npm run build` has not been run
this cycle. It must pass, because `npm run build` runs `prisma generate`
first — a schema-adjacent change that silently breaks generation is exactly
the kind of "breaking code" that unit tests miss.

**Step 4 — Run the full E2E suite.** All 42 specs, not just the two spot
checks used for this plan.

**Step 5 — Fix the OpenAPI drift.** `lib/docs/openapi.ts` and
`lib/docs/openapi.json` were modified during this session (by the other
session). After any API change, `npm run docs:generate` must produce **no
`git diff`** — the script's own header calls that "the drift check". Then
`tests/unit/docs/openapi-route-parity.test.ts` must pass.

### Definition of done

- [x] `vitest run` → 2579/2579 passing (147 files). Up from 2522 — 57 new
      tests, and 0 regressions.
- [x] `eslint .` → 0 errors, **0 warnings** (down from 93).
- [x] `tsc --noEmit` → 0 errors.
- [x] `npm run build` → succeeds.
- [x] `npm run docs:generate` → no git diff; 408 OpenAPI parity tests pass.
- [ ] The full Playwright suite is green — **blocked on the baseline
      regeneration**, see below.

#### §5 Step 4 — the full E2E suite (measured 2026-11-21)

**392 passed · 20 failed · 2 skipped** (17.4m). Every one of the 20 failures
is a visual baseline. **None reveals a real defect.**

The attribution was done by an **A/B against clean HEAD** — the same 13
specs run twice, once with the branch stashed:

| | failures | passed |
|---|---|---|
| clean HEAD | 20 | 105 |
| this branch | 20 | 105 |

Diffing the two failure-name sets (`comm`) gives the answer:

- **19 identical in both** — pre-existing. My branch neither fixed nor broke
  them. They are stale for a reason that predates this work: the 54-ward
  dev-store change (`69d07c9`, 2026-11-18) landed *after* the baseline
  refresh (`dc465a3`, 2026-11-17) — `git merge-base --is-ancestor 69d07c9
  dc465a3` is false.
- **1 fixed by this branch** — `home-feed-in-progress` (the pinned clock).
- **1 newly failing on this branch** — `report-location-out-of-bounds`. On
  clean HEAD it PASSES, because the baseline captured the BUG-4 desktop
  geofence banner. This branch hides that banner, so the baseline no longer
  matches. The test is correctly reporting that the bug was fixed.

So all 20 fall into four causes, and every one needs the same remedy:

| Cause | Count | What the baseline captured |
|---|---|---|
| (A) pre-fix wall-clock ages | 8 | "14 day ago" / "17 days" — the 2026-11-17 capture, read against the wall clock. The pin says "2 day ago" / "7 days". |
| (B) the pre-BUG-4 desktop geofence banner | 1 | The banner covering the map on desktop. |
| (C) pre-existing (the 54-ward change) | 7 | The wards column reading 2, where the render now reads 54. |
| (D) platform rasterisation | 1 | Identical *text* in both images — only the glyph antialiasing differs, because the baseline was rendered on ubuntu-latest and the local run on Windows. |

Cause (D) is the sharpest reminder of the rule: these PNGs must be
regenerated on ubuntu-latest and **never** by hand on Windows.

#### Why the regeneration is blocked, and on what

`regenerate-baselines.yml` starts with `actions/checkout@v4`, so it
regenerates against whatever is **committed**. If the code fixes are not
committed, the workflow would re-capture the old buggy render and the
baselines would still be wrong.

The standing constraint is that nothing is committed or pushed without the
user's verification — the tree stays dirty and the user stages it. So the
sequence is:

1. **The user** commits the branch (source fixes + the new tests).
2. `gh workflow run regenerate-baselines.yml --scope route-specs`
3. `gh run download` → the `refreshed-baselines` artifact.
4. Commit **only** the PNGs that byte-differ.

Note that step 2 regenerates the **whole** route-spec family, not just the
13 failing specs, so it may rewrite PNGs that did not need it. That is
harmless — they are rendered on the asserting platform — but step 4 must
still commit only the byte-differing files.

A caution for the future: three PNGs (`10-dispatcher-queue`,
`13-dispatcher-map`, `14-crew-assignments`) were accidentally staged with
Windows-rendered content during the investigation. They were unstaged and
restored to their committed content; the tree now holds only the original
baselines.

---

## 6. Fix bugs that are holding us back

### Intent

Fix any bugs that are holding us back.

### BUG-1 (CRITICAL) — The login rate limiter locks out the 5th login from an IP

**Measured:**
```
login #1: 200   #2: 200   #3: 200   #4: 200   #5: 429   #6: 429
```

**Mechanism.** `lib/platform/rate-limit.ts`:
```ts
const IS_DEV = process.env.NODE_ENV !== 'production';
const RATE = 1;                    // tokens per second
const CAPACITY = IS_DEV ? 4 : 1;  // burst capacity
```
`app/api/v1/auth/login/route.ts:87` calls `rateLimit(\`login:${ip}\`)` **before**
the credential check, and `clientIp()` (line 81) falls back to
`'unknown'` when there is no `x-forwarded-for` header. So:

- **In production** (`CAPACITY = 1`): a single user can log in **once per
  second**. Two tabs, or a double-submit, gets a 429.
- **Behind a shared IP** (office, campus, mobile carrier NAT): the 5th
  distinct user on that IP in a given second is locked out — **regardless of
  whether their credentials are correct.**
- **In dev** (`CAPACITY = 4`): the role walkthrough does exactly 5 logins and
  the 5th is rejected — which is why the citizen's "sees resolved" and
  "rates the resolution" steps report 401s.

**Why this is the top bug.** It is simultaneously a production correctness
problem, a shared-NAT usability problem, and the thing making the E2E suite
unreliable. It is also the reason the walkthrough "passes" while reporting
12 gaps — a test that cannot fail, masking the real state.

**Fix.** Separate the two concerns the current code conflates:

| Concern | Current | Proposed |
|---|---|---|
| **Burst** (a user double-clicking) | capacity 4 dev / 1 prod | keep a small burst (e.g. 5) — but see below |
| **Brute force** (many *failed* attempts) | not actually enforced — the bucket is charged on *every* login, success or failure | charge the bucket only on a **failed** attempt |
| **Lockout** | `lockedForMs(attemptKey)` — separate mechanism, key `'login:${ip}'` | see below |

The cleanest change, and the one that fixes the shared-NAT problem without
weakening brute-force protection:

1. **Charge the rate-limit bucket only on failed authentication.** A
   successful login should never be rate-limited — the credential was correct.
   This alone fixes the 5-login walkthrough and the shared-NAT lockout.
2. **Raise the burst capacity** to a value that tolerates a burst of genuine
   logins from one NAT (e.g. 10) while keeping the 1 token/second refill.
3. **Key the brute-force bucket per identifier** — `login:<phone>` — rather
   than per IP, so one user's failures cannot lock out a whole office. The
   `lockedForMs` lockout already exists; re-key it the same way.
4. Keep `x-forwarded-for` handling, but **do not fall back to the literal
   `'unknown'`** for the bucket key — a shared `'unknown'` bucket is exactly
   the failure mode. Use a stable per-connection fallback or skip limiting
   when the real IP is unknown (and log it).

**Verification:** a test that performs 12 rapid logins as **12 different
users from one IP** must all succeed; a test that performs 12 rapid
**failed** logins for one phone must be throttled from the ~5th onward.

**Also required:** the walkthrough must not depend on the limiter's
tolerance. Add ≥1s spacing between persona logins, or call
`_resetRateLimits()` (already exported at `lib/platform/rate-limit.ts:52`)
between personas. **Belt and braces** — the fix above is right, but a test
suite should not be one request away from a flake.

### BUG-2 — The dispatcher map never renders (see §3, C1)

`app/dispatcher/map/page.tsx:801-819`. A bare `…` where a map should be.
Not a flake: it is the loading skeleton *and* the dynamic-import fallback.

### BUG-3 — The admin ward page's impossible instruction (see §3, C2)

`app/admin/cities/[id]/wards/page.tsx:321`.

### BUG-4 — The geofence overlay covers the map on desktop and duplicates the message (see §3, M7)

`app/report/(create)/location/page.tsx:417-420`. The class
`report-geofence-overlay` **does not exist in any CSS file** — the intended
mobile-only rule was never written, so the "mobile-only" comment is a lie.

### BUG-5 — The dev store's `findMany` silently ignores `skip`

`lib/dev-store.ts:2041` lists `'skip'` in `KNOWN_ARGS`, but the implementation
(line ~2086) honours only `take`. A documented API surface that does not
exist. `lib/admin/tickets-query.ts:153` works around this by stripping
`createdAt` before the call and filtering in JS.

### BUG-6 — The dev store cannot represent a `Crew`, so the crew picker is fiction

See §4, item 11. `grep -n "crews" lib/dev-store.ts` → zero hits. Every E2E
test of crew assignment validates a data model production does not have.
This is the reason a "passing" crew-assignment test proves very little.

### BUG-7 — `findWardAt` may resolve a point to no ward, and the report is blocked

**Not a bug — a correctly-implemented guard, but it needs a UI affordance.**
`app/report/(create)/location/page.tsx` blocks submission when the pin
resolves to no ward (`handleContinue` bails; the Continue button is
disabled). Four DNCC wards have centroids outside their own polygons, and
Dhaka Cantonment is an enclave with no ward of its own. The page already
offers a one-tap "move to home ward" recovery (`handleMoveToHomeWard`).
*Recommendation:* keep the guard (it prevents the misfiled-ward bug), but make
the recovery affordance more prominent — a citizen who drags their pin into
an enclave should not hit a dead button.

### BUG-8 — `SessionProvider` treats any non-2xx from `/api/auth/status` as "signed out"

`components/SessionProvider.tsx:134`:
```ts
if (!res.ok) return { authenticated: false, session: null };
```
The admin pages then redirect to `/login` on `authenticated === false`
(`app/admin/tickets/page.tsx:100-104`, `app/admin/audit/page.tsx:96-100`).

**Impact.** A transient 500 or a 429 from `/api/auth/status` — a server blip,
a rate limit, a slow dev-compile — logs a **signed-in user out of the UI**
and bounces them to the login page, even though their session is perfectly
valid. The `/api/auth/status` route always returns 200 today, so this is
latent rather than active, but it is a real fragility: the endpoint sits
behind no cache and no error envelope, so any future throw turns into a
spurious logout.

*Fix:* distinguish "the server said I am not signed in" (a 200 with
`authenticated: false`) from "the server did not answer" (a network error or
a 5xx). The latter should leave the session state **unknown** (`null`) — which
every consumer already handles by not redirecting — rather than false.

### BUG-9 — Two walkthrough gaps are harness artifacts, not product bugs

Recorded so they are not "fixed" in the product by mistake:

- The **admin audit 401** was transient. Verified by re-capture: the admin
  audit page renders the full audit table with real entries (screenshot
  verified).
- The **report summary empty shell** is the harness deep-linking past steps
  1–4 (§3, C4).

### Definition of done

- [x] BUG-1 fixed and covered by a test (12 users / 1 IP → all succeed;
      12 failed attempts / 1 phone → throttled).
- [x] BUG-2, BUG-3, BUG-4 fixed and visually verified.
- [x] BUG-5 fixed — `skip` either implemented or removed from `KNOWN_ARGS`.
- [x] BUG-6 fixed — `Crew` exists in the dev store.
- [x] BUG-8 fixed — a server error no longer logs the user out.
- [x] The walkthrough reports **zero** gaps and **zero** blockers.

---

## 7. Sequencing, risk, and verification

### The order that minimises rework

```
Phase 0  ── Unblock the red suite
            ├─ Fix the 2 stale ward-layer assertions (§5)
            ├─ Fix the login rate limiter (§6, BUG-1)
            └─ Fix SessionProvider's false-logout (§6, BUG-8)
                         │
Phase 1  ── Make the truth visible
            ├─ Turn the walkthrough's observe() into expect() (§2)
            ├─ Write tests/38-citizen-journey.spec.ts (§2)
            └─ Run the full E2E suite; triage what surfaces (§5)
                         │
Phase 2  ── Unbreak the UI (critical first)
            ├─ Dispatcher map skeleton (§3, C1)
            ├─ Ward page instruction (§3, C2)
            ├─ WebAuthn shell (§3, C3)
            └─ Geofence overlay CSS (§3, M7)
                         │
Phase 3  ── Mobile UI pass (§3, M1–M3, m1)
                         │
Phase 4  ── Backend richness, Tier 1 then Tier 2 (§4)
            ├─ /api/health, request-id, logger          ✓ DONE
            ├─ The 9 missing indexes + a migration      ✓ DONE
            ├─ The 4 ticket lifecycle timestamps
            ├─ Cursor pagination on the 7 list routes
            ├─ One shared scope predicate
            └─ Batch the category + trail N+1s
                         │
Phase 5  ── Dev-store fidelity (§4, Tier 3)
            ├─ Crew, PushSubscription, User provisioning columns
            ├─ skip/cursor in devDb.ticket.findMany
            └─ The ticketPhoto sort tiebreak
                         │
Phase 6  ── UI consolidation (§3, Phase 3–5)
            ├─ One pill, one card, one button, one chrome, one table
            ├─ Migrate the admin tables to DataTable
            └─ Keyboard paths on the maps
                         │
Phase 7  ── Screenshot sweep (§1)
            ├─ Build scripts/capture-pages.mjs
            ├─ Capture all 38 routes × 2 viewports × themes
            └─ Write screenshots/INDEX.md
                         │
Phase 8  ── Re-baseline + final verification (§3, Phase 6)
            ├─ gh workflow run regenerate-baselines.yml   (ubuntu-latest ONLY)
            ├─ npm run build
            ├─ vitest run / eslint / tsc / docs:generate
            └─ Full Playwright suite green
```

**Why Phase 0 comes first:** a red unit suite blocks verification of
everything else, and the rate limiter makes every multi-login E2E run
unreliable. Both are small, isolated changes with a large blast radius
removed.

**Why the screenshot sweep is last:** every UI phase changes pixels. Capturing
early means re-capturing repeatedly; capturing last means one clean pass.

### Verification matrix

| Change | Verified by |
|---|---|
| Ward-layer test fix | `vitest run tests/unit/ward-aware-location-regression.test.ts` |
| Rate limiter | New unit test: 12 users/1 IP succeed; 12 failures/1 phone throttle |
| `Crew` in the dev store | `tests/21-dispatcher-crew-picker.spec.ts` + the admin users spec |
| `/api/health` | `curl -s localhost:3000/api/health` |
| New indexes | `tests/unit/prisma-indexes.test.ts` — the schema and the migration chain agree, checked by Prisma's own diff engine. Verified against a throwaway PostgreSQL 16 container: the chain applies with `prisma migrate deploy` and the planner uses all nine |
| Ticket timestamps | A new ticket's `routedAt` is populated after a route transition |
| Cursor pagination | Each of the 7 routes: page 1, then `?cursor=` → page 2, no overlap |
| Scope predicate | `tests/unit/dispatcher-scope.test.ts` + `tests/unit/crew-scope.test.ts` — **the ward-before-department ordering is pinned here** |
| OpenAPI drift | `npm run docs:generate` → no `git diff`; `tests/unit/docs/openapi-route-parity.test.ts` |
| UI changes | Screenshot review + `gh workflow run regenerate-baselines.yml` |
| Everything | `vitest run` · `eslint .` · `tsc --noEmit` · `npm run build` · full Playwright |

### Environment contract for local runs

```bash
# The dev server (dev store, so /api/dev/login works)
npm run dev:feat            # port 3000

# Running the Playwright suite against an ALREADY-RUNNING server
BASE_URL=http://localhost:3000 \
  ./node_modules/.bin/playwright test --config=playwright.config.local.ts
```

`playwright.config.local.ts` expects the server on **3100** by default and its
`webServer` block is a no-op — so `BASE_URL` must be set, or the run times out
waiting 60s for a server that never starts.

The **test process** must see these, or the specs fail for reasons unrelated
to the code:

| Variable | Value | Why |
|---|---|---|
| `CITYFIX_DEV_STORE` | `1` | Without it `/api/dev/login` → 404 and every authenticated spec fails on its first request |
| `DEV_SKIP_WEBAUTHN` | `1` | Short-circuits `requireWebAuthn` for admin writes. The seam requires `isDevStore() && DEV_SKIP_WEBAUTHN === '1'` — both, or it does not apply |
| `CITYFIX_SEED_NOW` | `2026-11-06T09:44:00.000Z` | Freezes the server clock so timestamps are reproducible |
| `NEXT_PUBLIC_CITYFIX_SEED_NOW` | same | The server-only var is invisible to the browser bundle; without the public twin a client component renders the wall clock and React throws a hydration mismatch |
| `OTP_PROVIDER` | `stub` | The stub provider returns `dev_code`; any OTP path needs it |
| `TZ` | `Asia/Dhaka` | Pins the process timezone so the render agrees with `lib/format/datetime.ts` |

### Platform constraints to respect

1. **Baselines must be regenerated on ubuntu-latest, never on Windows.**
   Chromium rasterizes Noto Sans Bengali differently per platform; a
   Windows-generated baseline drifts past the 1% tolerance on CI and vice
   versa. Use `gh workflow run regenerate-baselines.yml`.
2. **Two Next dev servers sharing one `.next` corrupt each other.** Stop all
   servers, `rm -rf .next`, start one, warm the routes. (The repo already has
   `dev:store` using a separate `.next-store` dist dir for exactly this.)
3. **Never run a bare `git checkout -- .`** — it silently reverted 19
   uncommitted source files here once. Scope every checkout to explicit
   paths.
4. **`page.reload()` resets `window` but not `sessionStorage`** — a one-shot
   guard on `window` re-fires after a reload, which silently emptied three
   baselines once.
5. **Login phone shape is `+8801` plus NINE digits.** A 12-digit seeded phone
   can never log in; use the `+88019900000N` block.
6. **The ward is an authorisation boundary, not a locality label.** A seeded
   ticket must live in its assignee's ward, or it vanishes from every list.
7. **`DHAKA_CENTER` is in Ward 19, not the demo Ward 14** — the default pin
   files reports where no dispatcher can see them.
8. **Use the `*Displayable*` photo-url helpers** on every human-facing
   thumbnail; a degenerate 1×1 swatch renders as an empty grey square.
9. **A `Button` whose content is a layout needs `rawChildren`** — the label
   span hides flex children and the category cards collapse into a column.
10. **A sticky ancestor traps its descendants' z-index** — an overlay that
    must beat page content needs a portal, not a bigger number.

### Known non-goals for this cycle

- PostGIS geometry columns (needs a Postgres extension migration).
- Redis-backed rate limiting (the in-process limiter is adequate for a single
  instance; the swap point is `lib/platform/rate-limit.ts`).
- Nonce-based CSP (`next.config.js:73-74` ships `'unsafe-inline' 'unsafe-eval'`).
- Postgres row-level security for multi-tenant isolation.
- The `supervisor` role in the Prisma enum (`lib/admin/users.ts:266`).
- ADR-006, which is missing from `docs/adr/` and is the one that would
  resolve KNOWN_ISSUES #7. **That is a human decision — raise it, don't code
  around it.**

---

## Appendix A — Route inventory (38 pages)

| Section | Routes |
|---|---|
| **Public / auth (5)** | `/` · `/splash` · `/login` · `/register` · `/verify-otp` |
| **Citizen (3)** | `/home` · `/feed` · `/profile` |
| **Citizen report flow (6)** | `/report/location` · `/report/photo` · `/report/category` · `/report/note` · `/report/summary` · `/report/[id]/submitted` |
| **Citizen reports (2)** | `/reports` · `/reports/[id]` |
| **Dispatcher (6)** | `/dispatcher` · `/dispatcher/map` · `/dispatcher/monitor` · `/dispatcher/dedup` · `/dispatcher/performance` · `/dispatcher/tickets/[id]` |
| **Crew (5)** | `/crew` · `/crew/map` · `/crew/activity` · `/crew/safety-guide` · `/crew/tickets/[id]` |
| **Admin (10)** | `/admin` · `/admin/audit` · `/admin/cities` · `/admin/cities/[id]/setup` · `/admin/cities/[id]/taxonomy` · `/admin/cities/[id]/users` · `/admin/cities/[id]/wards` · `/admin/cities/[id]/adoption` · `/admin/tickets` · `/admin/tickets/[id]` |
| **Dev-only (1)** | `/dev/login` |

Plus **65 API route handlers** (78 operations) under `app/api/`.

## Appendix B — Seeded personas

All use password **`12345678`**.

| Role | Phone (login form) | Phone (E.164) | Ward / Dept |
|---|---|---|---|
| citizen — Rahim | `01711000000` | `+8801711000000` | ward_14 |
| dispatcher — Habib | `01711000001` | `+8801711000001` | ward_14 / dept_streetlight |
| crew — Rashid | `01711000002` | `+8801711000002` | ward_14 / dept_streetlight |
| admin — Anwar | `01711000003` | `+8801711000003` | city-wide |
| crew — Karim | `01711000004` | `+8801711000004` | ward_14 / dept_roads |
| crew — Jamal | `01711000005` | `+8801711000005` | ward_other / dept_waste |

## Appendix C — Where things live

| Concern | Location |
|---|---|
| Design tokens | `design-artifacts/D-Design-System/01-Visual-Design/tokens.css` (imported by `app/globals.css`) |
| UI primitives | `components/ui/` — 40 files, ~7,100 lines |
| Auth guards | `lib/auth/guards.ts` — `requireRole`, `requireSameCity`, `requireScope`, `requireWebAuthn`, `ApiError` |
| Sessions | `lib/auth/session.ts` (prod) · `lib/dev-session.ts` (dev store) |
| Data facade | `lib/db-switch.ts` — the dev-store/Prisma switch point |
| Dev store | `lib/dev-store.ts` — 2,664 lines: types, `seed()`, `devDb` (a 1,085-line Prisma emulator) |
| OpenAPI | `lib/docs/openapi.ts` (hand-written, 3,799 lines) → `lib/docs/openapi.json` |
| Rate limiting | `lib/platform/rate-limit.ts` |
| Transaction helper | `lib/platform/transaction.ts` |
| Blob storage | `lib/storage/blob.ts` (770 lines), `lib/storage/blob-provider.ts` |
| Audit | `lib/platform/audit.ts` · `lib/admin/audit-query.ts` |
| Transitions | `lib/platform/transitions.ts` |
| Dedup | `lib/platform/dedup.ts` · `lib/geo/ward-lookup.ts` |
| Map layers | `lib/map/ward-layers.ts` (new) · `lib/map/osm-raster.ts` · `lib/ui/map-colors.ts` |
| E2E helpers | `tests/helpers/auth.ts` · `hydration.ts` · `fixtures.ts` · `compare.ts` |
| Visual baselines | `tests-mockups/baselines/` · contract in `tests-mockups/README.md` |
| Known issues | `docs/KNOWN_ISSUES.md` — 33 numbered issues |
| Security audit | `docs/SECURITY_AUDIT.md` |
| Concurrency audit | `docs/CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md` |
| Production readiness | `docs/PRODUCTION_READINESS_CHECKLIST.md` (the only **scored** register) |
| Runbook | `runbook.md` — port rules, personas, db setup, common problems |

## Appendix D — Documents to correct while in here

`docs/KNOWN_ISSUES.md` #17–#21 records the API error-shape divergences as
deliberate. `docs/CONCURRENCY_AND_ACCOUNTABILITY_AUDIT.md` §B.3's "no
computation reads `slaPolicy`" is now **stale** — `lib/dispatcher/sla-resolve.ts`
was added in Wave 4. Fix the stale claim rather than leaving a doc that
contradicts the code.

## Appendix E — Session inventory (measured 2026-11-18)

| PID | Command |
|---|---|
| 5840 → 18444 | `puku-cli --continue` — the other session |
| 30520 → 6128 | `puku-cli` — this session |
| 5900 → 14644 | `next dev -p 3000` — the dev server (dev store enabled) |

⚠️ **The other session is actively editing this repo** — during this
planning session it modified `tests/unit/ward-aware-location-regression.test.ts`
and added `tests/unit/staff-ward-layers.test.ts`. **Coordinate before
editing overlapping files.** Re-read any file's current state immediately
before editing it.

⚠️ **Do not start a second `next dev` in this project** — two servers sharing
one `.next` corrupt each other's routes (the repo already provides
`npm run dev:store` with a separate `.next-store` dist dir for this).
