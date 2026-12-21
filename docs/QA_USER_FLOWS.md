# CityFix — QA User Flows & Demo Playbook

This guide provides seeded credentials and step-by-step walkthroughs to verify the full end-to-end flow across all four CityFix roles.

---

## 1. Seeded Demo Personas

Both `CITYFIX_DEV_STORE=1` (`lib/dev-store.ts`) and `npm run db:seed` (`prisma/seed.ts`) provision the exact same personas for **Dhaka North City Corporation (`dhaka-north`)**.

**Universal demo password:** `12345678`

| Persona | Role | Identifier / Login | Ward | Department / Crew | Scope Notes |
|---|---|---|---|---|---|
| **Rahim** (`রহিম`) | `citizen` | Phone: `+8801711000000` (NID `1234567890`) | Ward 14 | — | Can report in Dhaka North and view/rate own tickets |
| **Habib** (`হাবিব`) | `dispatcher` | Phone: `+8801711000001` | Ward 14 | `streetlight-maintenance` | Triages Ward 14 streetlight + `other` tickets |
| **Rashid** (`রশিদ`) | `crew` | Phone: `+8801711000002` | Ward 14 | `streetlight-maintenance` (*Mirpur Streetlight Team*) | Works Ward 14 streetlight tickets |
| **Karim** (`করিম`) | `crew` | Phone: `+8801711000004` | Ward 14 | `roads-drainage` (*Mirpur Roads Team*) | Works Ward 14 pothole & drainage tickets |
| **Jamal** (`জামাল`) | `crew` | Phone: `+8801711000005` | **Ward 20** | `waste-management` (*Mirpur Waste Team*) | Handles garbage tickets; Ward 20 keeps cross-ward rejection testable |
| **Anwar** (`আনোয়ার`) | `admin` | Email: `admin@cityfix.bd` (Phone: `+8801711000003`) | City-wide | — | Requires WebAuthn passkey/assertion for writes |

### Fast Login Shortcuts (Dev Store Only)
When running with `CITYFIX_DEV_STORE=1`:
- Visit `/dev/login` in the browser for one-click role switching, **or** `POST /api/dev/login?role=citizen|dispatcher|crew|admin`.
- During `/register` or `/verify-otp`, `POST /api/v1/auth/send-otp` returns a `dev_code` field in the JSON response because `OTP_PROVIDER=stub` is active (in production, `dev_code` is never returned).

---

## 2. Full End-to-End Flow Walkthrough

### Step 1: Public Discovery & Citizen Onboarding
1. **`/splash`** — Opens the Bangla-first welcome screen (toggle language EN/BN or light/dark theme via header/profile controls).
2. **`/feed`** & **`/home`** — Public city activity feed and interactive MapLibre map showing ward boundaries and anonymized activity.
3. **`/register` -> `/verify-otp`** *(or `/login`)* — Register with a `+880` phone + NID + password (or log in as Rahim `+8801711000000` / `12345678`).

### Step 2: Citizen Submits an Issue (5-Step Wizard + Confirmation)
1. **`/report/location`** — Pick a coordinate inside Dhaka North (e.g., Ward 14). The map resolves the ward via `Ward.polygonGeoJson`.
2. **`/report/category`** — Choose a category (e.g., **Broken streetlight** — Ward 14 matches Habib & Rashid).
3. **`/report/photo`** — Upload up to the category cap (`2` photos for `streetlight`, `3` for other categories). Client downscales to 1600px JPEG.
4. **`/report/note`** — Add an optional Bangla or English description.
5. **`/report/summary`** — Review location, category, photos, and note, then submit (`POST /api/tickets`):
   - **Dedup prompt test:** Submitting within `50m` of an open same-category ticket shows the existing match (`200 dedup_match: true`). Declining creates the ticket with a `DedupFlag` for Habib.
6. **`/report/[id]/submitted`** — Displays the created ticket reference ID and links to tracking.
7. **`/reports` & `/reports/[id]`** — Verify initial `submitted` status trail, `beforePhotoUrls`, and that `assignedCrewId` / `internalNote` are **not** visible.

### Step 3: Dispatcher Triages, Reviews Duplicates & Assigns Crew
Sign in as **Habib** (`dispatcher`) and open **`/dispatcher`**:
1. **`/dispatcher`** — Queue sorted by priority (`urgent` -> `low`) and age, with live SLA countdown chips (`not_started` while `submitted`).
2. **`/dispatcher/tickets/[id]`**:
   - Transition ticket from `submitted` -> `routed` (this starts the SLA clock and sets `routedAt`).
   - Raise priority (e.g., `normal` -> `high`) and add an `internalNote` (verify citizen `/reports/[id]` still cannot see it).
   - Assign **Rashid** (`user_crew_rashid`). Verify capacity badge (limit = 5 active jobs) and that out-of-ward/out-of-department crew (e.g., Jamal) are blocked by the backend (`403`).
3. **`/dispatcher/dedup`** — Confirm a pending `DedupFlag` (closes the duplicate ticket with `duplicateOfId`) or dismiss it.
4. **`/dispatcher/map`**, **`/dispatcher/monitor`**, **`/dispatcher/performance`** — Verify spatial ticket pins, stale/at-risk SLA alerts (and acknowledge marker on monitor), and crew resolution charts.

### Step 4: Field Crew Executes & Uploads Proof
Sign in as **Rashid** (`crew`) and open **`/crew`**:
1. **`/crew`** — View assigned Ward 14 streetlight tickets (and test offline/write-queue resilience if toggling connectivity).
2. **`/crew/tickets/[id]`**:
   - Transition ticket from `routed` -> `in_progress` (sets `startedAt`).
   - Upload an after-work photo (`POST /api/v1/crew/tickets/[id]/photos`, stored with `uploadedByRole='crew'`).
   - Transition ticket from `in_progress` -> `resolved` (sets `resolvedAt`, clears `dedupKey`).
3. **`/crew/map`**, **`/crew/activity`**, **`/crew/safety-guide`** — Inspect ward map layers, crew activity log, and safety checklist.

### Step 5: Citizen Resolution Verification & Feedback
Sign back in as **Rahim** (`citizen`) and visit **`/reports/[id]`**:
1. Confirm the status trail shows `submitted` -> `routed` -> `in_progress` -> `resolved`, with staff actors anonymized as **City corporation** / **সিটি কর্পোরেশন**.
2. Confirm both **Before** (`beforePhotoUrls`) and **After** (`afterPhotoUrls`) photo groups render cleanly.
3. Submit post-resolution feedback (`POST /api/tickets/[id]/feedback`) and confirm the rating updates dispatcher metrics.

### Step 6: City Admin Governance & WebAuthn Step-Up
Sign in as **Anwar** (`admin`, `admin@cityfix.bd`) and visit **`/admin`**:
1. **`/admin`** — Overview dashboard across cities/wards.
2. **`/admin/cities`**, **`setup`**, **`wards`**, **`taxonomy`**, **`users`**, **`adoption`**:
   - Register a passkey in **`/profile`** (or browser virtual authenticator in Playwright).
   - Perform any admin write (e.g., update `dedupRadiusMeters`, edit a category SLA, toggle user status, or import staff CSV). Notice each write prompts a **one-shot WebAuthn assertion**.
3. **`/admin/tickets` & `/admin/tickets/[id]`** — Inspect city-wide tickets without ward scoping.
4. **`/admin/audit`** — Verify the append-only `AuditEntry` ledger recorded every transition, priority edit, crew assignment, dedup resolution, and config change.

---

## 3. Automated Verification Equivalents

| Flow Scope | Automated Suite |
|---|---|
| Citizen auth & report funnel | `tests/05-auth-funnel-light.spec.ts`, `tests/07-report-see-and-pick-light.spec.ts`, `tests/08-report-location-map-light.spec.ts`, `tests/38-citizen-journey.spec.ts` |
| Dispatcher queue, dedup, map, priority | `tests/10-dispatcher-queue-light.spec.ts` through `tests/13-dispatcher-map-light.spec.ts`, `tests/21-dispatcher-crew-picker.spec.ts`, `tests/36-dispatcher-priority.spec.ts` |
| Crew portal & after-photo upload | `tests/14-crew-assignments-light.spec.ts`, `tests/15-crew-ticket-light.spec.ts`, `tests/23-crew-after-photo-file-upload.spec.ts` |
| Admin WebAuthn, cities, audit, tickets | `tests/16-admin-webauthn-light.spec.ts` through `tests/19-admin-tickets-light.spec.ts` |
| API & domain concurrency | `npm run test:unit` (153 files, 2,678 tests) |
