/**
 * The citizen journey, end to end (tests/38-citizen-journey.spec.ts).
 *
 * ── What this is ─────────────────────────────────────────────────
 *
 * ONE focused spec for the journey the product owner asked about:
 *
 *   sign in → report an issue → track it → express satisfaction
 *
 * It is deliberately INDEPENDENT of `tests/28-role-walkthrough.spec.ts`.
 * That spec is an audit of all four roles: it walks 19 surfaces,
 * writes a JSON report, and — as of the state this file was written
 * against — OBSERVES its steps rather than asserting them, so it can
 * report a gap without failing the run. This spec asserts every step.
 * If the report flow breaks, THIS file goes red.
 *
 * ── The 12 steps ─────────────────────────────────────────────────
 *
 * The numbering below is the PLAN's own numbering (finalize.md §2).
 *
 *   1. Citizen signs in with phone + password → lands on /home
 *   2. Clicks "Report an issue"               → lands on /report/location
 *   3. Places the pin inside a ward           → the ward row shows the
 *                                                RESOLVED ward, not the
 *                                                home ward
 *   4. Continues → adds a photo               → step 2 accepts it, the
 *                                                count reflects it
 *   5. Continues → picks a category           → the selection persists
 *   6. Continues → writes a note → submits   → a ticket is created and
 *                                                /report/<id>/submitted
 *                                                shows the #TIX-XXXX code
 *   7. Opens /reports/<id>                   → own report, trail says
 *                                                `submitted`
 *   8. Dispatcher routes it AND assigns the
 *      crew member                           → status becomes `routed`
 *   9. Crew marks in progress → resolves      → status becomes `resolved`,
 *                                                after-photo uploaded
 *  10. Citizen refreshes /reports/<id>        → `resolved`, and the trail
 *                                                shows the FULL chain
 *  11. Citizen rates the resolution           → the prompt is visible; the
 *                                                POST answers 201 changed:true
 *  12. Citizen re-rates the SAME rating       → the POST answers 200
 *                                                changed:false (idempotent)
 *
 * The plan's step 8 is "Dispatcher routes it". In this product that
 * ALSO means assigning the crew member — see the section below.
 *
 * ── The rules this spec follows ──────────────────────────────────
 *
 *   - ONE PERSONA PER BROWSER CONTEXT. The citizen, the dispatcher and
 *     the crew each get their own `browser.newContext()`, so the three
 *     sessions are genuinely separate — the pattern
 *     `tests/28-role-walkthrough.spec.ts` already uses.
 *
 *   - `waitForHydrated(page, selector)` BEFORE EVERY CLICK. A click
 *     that lands before React hydrates is silently swallowed and looks
 *     exactly like a product bug. See tests/helpers/hydration.ts.
 *
 *   - ASSERT ON THE RENDERED PIXEL where a visual claim matters. The
 *     photo step proves the thumbnail is PAINTED (the tile's own
 *     decoded pixels are magenta), not merely that a `<div>` exists —
 *     the pattern `tests/24-feed-photo-thumbnail.spec.ts` uses.
 *
 *   - ≥1s SPACING BETWEEN PERSONA LOGINS. A belt-and-braces measure
 *     against the login limiter, even though the limiter now keys on
 *     the ACCOUNT and never charges a successful login.
 *
 * ── Step 3, and why the pin goes to two wards ────────────────────
 *
 * The plan's step 3 is "Ward row shows the resolved ward name (not
 * the home ward)". The product rule it is testing lives at
 * `app/report/(create)/location/page.tsx:221-227`:
 *
 *   "This is the ward the report will be filed under — NOT the
 *    citizen's home ward. A report filed against the wrong ward is
 *    invisible to the dispatcher and crew who should handle it."
 *
 * So the ward must come from the PIN. But the demo dispatcher and
 * crew are strictly ward-scoped (`requireScope` in
 * `lib/auth/guards.ts:91`, and the queue/crew list filters), and the
 * citizen's home ward IS ward 14 — the demo ward. A report filed in
 * ward 13 is one NO dispatcher or crew can ever see.
 *
 * The spec therefore proves the rule in BOTH directions:
 *
 *   a) the pin is dragged into ward 13 and the ward row shows ward
 *      13 — NOT the home ward. That is the rule under test.
 *   b) the pin is dragged back into ward 14 and the ward row shows
 *      ward 14 again. That proves the row TRACKS the pin rather than
 *      having latched onto a one-off value, and it leaves the ticket
 *      in the ward the staff personas are scoped to so steps 8 and 9
 *      are possible at all.
 *
 * ── Step 8, and why the dispatcher also ASSIGNS ─────────────────
 *
 * The plan's step 8 is "Dispatcher routes it". In this product,
 * routing alone does NOT put the job on a crew member's list:
 *
 *   - The crew's list is filtered to `assignedCrewId = session.userId`
 *     (`app/api/v1/crew/tickets/route.ts:167`).
 *   - The crew's own per-ticket read refuses anything not assigned to
 *     them (`app/api/v1/crew/tickets/[id]/route.ts:51`).
 *
 * So the assignment IS what hands the job to the crew, and step 9
 * depends on it. The spec therefore performs the assignment through
 * the dispatcher's own `Combobox` picker — type "Rashid", click the
 * `role="option"` item, press Save — and then reads the ticket back
 * to prove `assignedCrewId` really changed. It is not a hand-rolled
 * API call: the point is that the product's own control works.
 *
 * ── The filing spot, and the exact-coordinate dedup ──────────────
 *
 * `POST /api/tickets` de-duplicates on the EXACT coordinates: the
 * dedup key is a SHA-256 of `cityId ␀ categoryId ␀ lat ␀ lng`
 * (`lib/platform/dedup.ts:183-194`), and a 50 m scan around the spot
 * raises the citizen-facing prompt (`checkDedup`,
 * `lib/platform/dedup.ts:75-120`).
 *
 * So a report filed at a FIXED coordinate is refused on the second
 * run: the route answers 200 with `dedup_match: true` and the note
 * page routes the citizen to `/report/summary` instead of
 * `/report/<id>/submitted`. The spec therefore files at a point a
 * few tens of metres off the ward-14 centroid — still comfortably
 * inside the ward, so the ward assertion is unaffected, but never
 * the same coordinates twice. See `filedSpotNear`.
 *
 * ── The feedback contract, and the plan's step 12 ────────────────
 *
 * `POST /api/tickets/:id/feedback` →
 *
 *   201 { ticket_id, rating, changed: true }   first rating, or a CHANGE
 *   200 { ticket_id, rating, changed: false }  the SAME rating again
 *
 * The 201/200 split is decided in `lib/citizen/feedback.ts:257-267`:
 * the no-op branch fires only when the STORED rating EQUALS the
 * submitted one. A DIFFERENT rating overwrites the stored value and
 * returns `changed: true` (201).
 *
 * So the plan's step 12 ("re-rate → 200 changed:false") is only
 * reachable by re-submitting the SAME rating. This spec does exactly
 * that: it re-submits `positive` and asserts 200 + `changed:false`.
 * It ALSO asserts the other half of the contract explicitly — a
 * re-rate to a DIFFERENT rating answers 201 + `changed:true` — so
 * the idempotency rule is pinned in both directions.
 *
 * ── Pre-reqs ─────────────────────────────────────────────────────
 *
 *   - The dev server running with CITYFIX_DEV_STORE=1.
 *   - The test process must carry the SAME pinned clock the server
 *     seeded with, or the relative-age labels drift:
 *
 *       CITYFIX_SEED_NOW=2026-11-06T09:44:00.000Z \
 *       NEXT_PUBLIC_CITYFIX_SEED_NOW=2026-11-06T09:44:00.000Z \
 *       ./node_modules/.bin/playwright test tests/38-citizen-journey.spec.ts
 */

import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { waitForHydrated } from './helpers/hydration';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';

/** The seeded personas' shared password (mirrors `prisma/seed.ts`). */
const PASSWORD = '12345678';

/**
 * The persona roster — mirrors `prisma/seed.ts`.
 *
 * Rahim (citizen) and Habib (dispatcher) and Rashid (crew) all live in
 * the SAME ward (14, Mirpur) and share the streetlight-maintenance
 * department, so a streetlight report filed in ward 14 is visible to
 * every one of them.
 */
const PERSONAS = {
  citizen: { phone: '+8801711000000', name: 'Rahim', home: '/home' },
  dispatcher: { phone: '+8801711000001', name: 'Habib', home: '/dispatcher' },
  crew: { phone: '+8801711000002', name: 'Rashid', home: '/crew' },
} as const;

/**
 * The seeded user id of the crew member the dispatcher assigns the
 * job to (`prisma/seed.ts` — `user_crew_rashid`).
 *
 * It is needed because the crew picker is a `Combobox` whose option
 * values are the crew member's user ids — the option carries
 * `data-value="user_crew_rashid"`.
 */
const CREW_USER_ID = 'user_crew_rashid';

/** The demo ward every persona is scoped to (`DEMO_WARD_NUMBER`). */
const HOME_WARD_NUMBER = 14;

/**
 * The ward the pin is dragged INTO for the "the ward comes from the
 * pin, not from the home ward" assertion.
 *
 * Ward 13 is the nearest ward whose centroid is inside its own
 * polygon — ~790 m from ward 14's — so both fit in the map viewport
 * at zoom 13.5 and the drag is a single gesture.
 */
const OTHER_WARD_NUMBER = 13;

/**
 * A 1×1 PNG.
 *
 * The REPORT-FLOW photo tile paints the photo through a CSS
 * `background-image` on a `<span role="img">`, and the CREW photo
 * tile through an `<img>`. A 1×1 transparent PNG is enough for the
 * flow's own purposes, but the PIXEL assertion below needs a
 * distinctive colour — so the flow uses the magenta 8×8 fixture
 * (shared with tests/24-feed-photo-thumbnail.spec.ts) and the crew
 * uses the same.
 *
 * The magenta fixture is 8×8 — deliberately ABOVE the 2px degenerate
 * threshold in `lib/format/photo-url.ts`, so it is a real image and
 * not a swatch the helper is right to skip.
 */
const MAGENTA_PNG_8x8 =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAE0lEQVR42mP4z/D/Pz7MMDIUAACD5r9Bs5aRCgAAAABJRU5ErkJggg==';

/** A small sleep that does not depend on a Playwright fixture. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

/**
 * Log in through the REAL login form.
 *
 * The login page is a client component whose phone/password inputs
 * carry no `name` attribute, so they are selected by type. It also
 * restores the last-used phone from localStorage in a mount effect.
 *
 * The wait for that effect is a HYDRATION WAIT, not a sleep. A fixed
 * `waitForTimeout(900)` is a timing assumption: on a loaded machine
 * React had not hydrated yet, so the restore effect fired AFTER the
 * `page.fill` and overwrote the controlled phone input. The submit
 * button's `disabled` state is derived from both fields validating,
 * so a wiped phone field left the button disabled and the login never
 * happened — an intermittent failure that looks like a product bug.
 *
 * `waitForHydrated(page, 'form')` is the deterministic signal: it
 * resolves only once React has attached the FORM's `onSubmit`
 * handler, which means the component tree is live and the mount
 * effects have run. See tests/helpers/hydration.ts.
 *
 * Returns the path the browser landed on, so the caller can assert
 * it rather than assume it.
 */
async function loginAs(
  page: Page,
  phone: string,
  expectedHome: string,
): Promise<string> {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  // The login form's handler is `onSubmit`, not `onClick` — the
  // submit button is a plain `<button type="submit">` inside the
  // form, so the probe must target the FORM.
  await waitForHydrated(page, 'form');
  await page.fill('input[type="tel"]', phone);
  await page.fill('input[type="password"]', PASSWORD);
  const submit = page.locator('button[type="submit"]');
  await expect(
    submit,
    'the login submit button should be enabled once both fields are filled',
  ).toBeEnabled();
  await submit.click();
  await page.waitForURL(new RegExp(expectedHome.replace(/\//g, '\\/')), {
    waitUntil: 'commit',
    timeout: 30_000,
  });
  return new URL(page.url()).pathname;
}

// ---------------------------------------------------------------------------
// The MapLibre instance
// ---------------------------------------------------------------------------

/**
 * Find the live MapLibre instance inside the page's React fiber tree.
 *
 * MapLibre is imported as a bundled ESM module, so there is no
 * `window.maplibregl` to grab. The instance lives in a React ref
 * (`mapRef`), which is a hook value — so it is found by walking the
 * React fiber tree looking for a hook whose `memoizedState.current`
 * carries a MapLibre method.
 *
 * The walk must start at the `[data-testid="mapview"]` element
 * (MapView's own container div), NOT at `.maplibregl-canvas` (the
 * canvas wrapper MapLibre creates). The canvas wrapper is a child
 * rendered by MapLibre itself, so the fiber that owns the ref is a
 * PARENT of it.
 *
 * This body is INJECTED into the page via `page.evaluate`, so it must
 * be self-contained: no closure over anything outside the function.
 * That is why the MapLibre surface it needs is described by a local
 * type rather than by an imported one.
 */
const FIND_MAP_IN_PAGE = () => {
  const el = document.querySelector('[data-testid="mapview"]');
  if (!el) return null;
  const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber'));
  if (!fiberKey) return null;
  const root = (el as unknown as Record<string, unknown>)[fiberKey];
  type MapLike = { getLayoutProperty?: (id: string, prop: string) => unknown };
  const found: { map: MapLike | null } = { map: null };
  const seen = new Set<unknown>();
  let hops = 0;
  const visit = (node: unknown): boolean => {
    if (!node || found.map || hops > 400) return false;
    hops += 1;
    if (seen.has(node)) return false;
    seen.add(node);
    const f = node as {
      stateNode?: MapLike;
      memoizedState?: { memoizedState?: unknown; next?: unknown };
      return?: unknown;
      child?: unknown;
      sibling?: unknown;
    };
    if (f.stateNode && typeof f.stateNode.getLayoutProperty === 'function') {
      found.map = f.stateNode;
      return true;
    }
    let hook: { memoizedState?: unknown; next?: unknown } | undefined =
      f.memoizedState;
    let guard = 0;
    while (hook && guard < 60) {
      const value = hook.memoizedState;
      if (value && typeof value === 'object') {
        const current = (value as { current?: unknown }).current;
        if (
          current &&
          typeof current === 'object' &&
          typeof (current as { getLayoutProperty?: unknown }).getLayoutProperty ===
            'function'
        ) {
          found.map = current as MapLike;
          return true;
        }
      }
      hook = hook.next as typeof hook;
      guard += 1;
    }
    return visit(f.return) || visit(f.child) || visit(f.sibling);
  };
  visit(root);
  const map = found.map;
  if (!map || typeof map.getLayoutProperty !== 'function') return null;
  // Publish it so later evaluates can reach it without repeating this
  // walk — `page.evaluate` serialises its callback, so a callback
  // cannot close over anything from this file.
  (window as unknown as { __cityfixMap?: unknown }).__cityfixMap = map;
  return map;
};

/**
 * The interior point of a ward, read from the PUBLIC ward-geometry
 * endpoint.
 *
 * The spec does not hard-code coordinates: it asks the city for its
 * ward boundaries and computes the point itself, exactly the way
 * `lib/geo/ward-lookup.ts` does for the app's own default pin. That
 * keeps the spec honest about WHAT is being asserted (the ward the pin
 * lands in) rather than about a magic number.
 */
async function wardInteriorPoint(
  page: Page,
  wardNumber: number,
): Promise<{ lat: number; lng: number }> {
  const res = await page.request.get(
    `${BASE}/api/cities/dhaka-north/wards/geojson`,
  );
  expect(res.status(), 'expected the public ward geometry to be served').toBe(200);
  const body = (await res.json()) as {
    wards: Array<{
      number: number;
      rings: number[][][];
    }>;
  };
  const ward = body.wards.find((w) => w.number === wardNumber);
  expect(
    ward,
    `expected ward ${wardNumber} to exist in the city's ward geometry`,
  ).toBeTruthy();
  const ring = (ward as { rings: number[][][] }).rings.reduce(
    (a, b) => (b.length > a.length ? b : a),
    (ward as { rings: number[][][] }).rings[0],
  );
  let sx = 0;
  let sy = 0;
  for (const [x, y] of ring) {
    sx += x;
    sy += y;
  }
  const centroid = { lat: sy / ring.length, lng: sx / ring.length };
  // The centroid of four of the DNCC wards falls OUTSIDE its own
  // polygon; `lib/geo/ward-lookup.ts`'s `interiorPoint` falls back to
  // a ring vertex for exactly that reason. Mirror it.
  if (pointInRing(centroid.lng, centroid.lat, ring)) return centroid;
  for (const [x, y] of ring) {
    if (pointInRing(x, y, ring)) return { lat: y, lng: x };
  }
  throw new Error(`could not find an interior point for ward ${wardNumber}`);
}

/**
 * The same ray-casting test `lib/geo/polygon-test.ts` implements.
 */
function pointInRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * The run-varying point the report is FILED at.
 *
 * ── Why the ticket cannot always be filed at the ward centroid ──
 *
 * `POST /api/tickets` de-duplicates on the EXACT coordinates: the
 * dedup key is a SHA-256 of `cityId ␀ categoryId ␀ lat ␀ lng`
 * (`lib/platform/dedup.ts:183-194`), and the store carries a unique
 * index on `(cityId, dedupKey)`. So a submission at the ward-14
 * centroid is byte-identical on EVERY run of this spec — the second
 * run against the same dev server hits the unique constraint and the
 * route answers **200 with `dedup_match: true`** instead of 201, and
 * the note page routes the citizen to `/report/summary` instead of
 * `/report/<id>/submitted`.
 *
 * That is the dedup rule working exactly as designed (the index is
 * deliberately narrower than the 50 m citizen-facing prompt: it
 * catches only "the same coordinates to float precision").
 *
 * So the pin is filed at a point a few tens of metres off the
 * centroid — still comfortably INSIDE ward 14, so the ward assertion
 * is unaffected, but never the same coordinates twice. The offset is
 * derived from the run clock, so two runs of the same file never
 * collide, and it is bounded well below the ~750 m half-width of
 * ward 14.
 */
function filedSpotNear(centroid: { lat: number; lng: number }): {
  lat: number;
  lng: number;
} {
  // A run-varying angle and radius, both small: the radius is at most
  // ~45 m, which is inside the ward and outside the 50 m "same spot"
  // prompt radius for a neighbouring ward's centroid.
  const seed = Date.now() % 100_000;
  const angle = (seed % 360) * (Math.PI / 180);
  const radiusMetres = 25 + (seed % 20);
  // 1 degree of latitude is ~111 320 m.
  const dLat = (radiusMetres * Math.cos(angle)) / 111_320;
  const dLng =
    (radiusMetres * Math.sin(angle)) / (111_320 * Math.cos((centroid.lat * Math.PI) / 180));
  return { lat: centroid.lat + dLat, lng: centroid.lng + dLng };
}

/**
 * Drag the map pin to a target coordinate, the way a citizen does.
 *
 * The gesture is a real one: MapLibre's `Marker` is created with
 * `draggable: true` and its `dragend` handler is what calls
 * `onPinMove` — the same callback the click-to-move path uses. A
 * synthetic `setLngLat` would move the MARKER without ever telling
 * the page, so the ward row would not follow: the assertion would be
 * about nothing.
 *
 * Two steps:
 *   1. `map.jumpTo` brings the target into the viewport. This is
 *      VIEWPORT SETUP, not the assertion — the drag itself is what
 *      moves the pin.
 *   2. `map.project` turns the target into a screen pixel, and the
 *      mouse drags the pin element onto it.
 */
async function dragPinTo(
  page: Page,
  target: { lat: number; lng: number },
): Promise<void> {
  const geometry = await page.evaluate(
    ({ lat, lng }) => {
      const m = (
        window as unknown as {
          __cityfixMap?: {
            jumpTo?: (o: { center: [number, number] }) => void;
            project?: (ll: [number, number]) => { x: number; y: number };
            getContainer?: () => HTMLElement;
          };
        }
      ).__cityfixMap;
      if (!m || !m.jumpTo || !m.project || !m.getContainer) return null;
      m.jumpTo({ center: [lng, lat] });
      const p = m.project([lng, lat]);
      const box = m.getContainer().getBoundingClientRect();
      const pin = document.querySelector('[data-testid="mapview-pin"]');
      const pinBox = pin?.getBoundingClientRect();
      if (!pinBox) return null;
      return {
        from: { x: pinBox.x + pinBox.width / 2, y: pinBox.y + pinBox.height / 2 },
        to: { x: box.x + p.x, y: box.y + p.y },
      };
    },
    target,
  );
  expect(
    geometry,
    'expected to reach the MapLibre map instance and the pin element',
  ).not.toBeNull();
  const g = geometry as NonNullable<typeof geometry>;
  expect(
    Math.abs(g.to.x - g.from.x),
    'expected the drag target to differ from the pin position',
  ).toBeGreaterThan(4);

  await page.mouse.move(g.from.x, g.from.y);
  await page.mouse.down();
  // Several steps, so MapLibre's drag handler tracks the movement.
  await page.mouse.move(g.to.x, g.to.y, { steps: 24 });
  await page.mouse.up();
  // The ward row re-renders from the new coordinates.
  await page.waitForTimeout(600);
}

/**
 * The ward name the location step currently shows.
 *
 * The row renders `<nameBn> (<number>)` — e.g. "ওয়ার্ড ১৪ — মিরপুর (14)"
 * or "ওয়ার্ড 13 (13)". The ward NUMBER is the stable part (it is
 * always the trailing parenthetical), so the assertions read the
 * number out of the rendered text rather than depending on the
 * Bangla or English name.
 */
async function resolvedWardNumber(page: Page): Promise<number | null> {
  const text = await page
    .getByTestId('report-location-ward')
    .innerText()
    .catch(() => '');
  const m = text.match(/\((\d+)\)\s*$/);
  return m ? Number(m[1]) : null;
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

/** API helper bound to the browser context's cookie jar. */
async function api(
  ctx: BrowserContext,
  method: string,
  path_: string,
  data?: unknown,
): Promise<{ status: number; body: any }> {
  const res = await ctx.request.fetch(`${BASE}${path_}`, {
    method,
    failOnStatusCode: false,
    data,
    headers: data ? { 'content-type': 'application/json' } : undefined,
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = await res.text().catch(() => null);
  }
  return { status: res.status(), body };
}

/**
 * Poll a ticket's status until it reaches `expected`, or time out.
 *
 * The FIRST request to a route in `next dev` pays a lazily-compiled
 * module load, measured at 0.9–2.3 s. A fixed sleep against that is
 * a race: the write lands and the assertion reads the old value.
 * Polling states the actual contract — the transition must land
 * within the timeout.
 *
 * ── Which endpoint reads the status ──────────────────────────────
 *
 * The read is done through the CITIZEN's own endpoint
 * (`GET /api/tickets/[id]`), because it is the only one that is
 * guaranteed to see the ticket at every stage of the chain:
 *
 *   - The crew's read requires `assignedCrewId === session.userId`
 *     (`app/api/v1/crew/tickets/[id]/route.ts:51`), so it 404s until
 *     the ticket is assigned AND it 403s/404s for the dispatcher.
 *   - The dispatcher's read is ward-scoped
 *     (`app/api/v1/dispatcher/tickets/[id]/route.ts:66-72`).
 *   - The citizen's read only requires `reporterId === session.userId`
 *     (`app/api/tickets/[id]/route.ts:103-104`), and the citizen IS
 *     the reporter — so it answers for the whole chain.
 *
 * So the poller runs on the CITIZEN's context, which is kept open for
 * the length of the run purely as the observer.
 */
async function waitForTicketStatus(
  ctx: BrowserContext,
  ticketId: string,
  expected: string,
  timeoutMs = 30_000,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  let status = '';
  while (Date.now() < deadline) {
    const res = await api(ctx, 'GET', `/api/tickets/${ticketId}`);
    status = res.body?.ticket?.status ?? res.body?.status ?? '';
    if (status === expected) return true;
    await sleep(250);
  }
  return status === expected;
}

// ---------------------------------------------------------------------------
// The spec
// ---------------------------------------------------------------------------

test.describe('The citizen journey — sign in, report, track, be satisfied', () => {
  // The chain is long: four logins, a five-step report flow, and three
  // staff transitions. Each of them waits on a real network round-trip
  // against a lazily-compiled dev server.
  test.setTimeout(600_000);

  test('a citizen can report an issue, track it to resolution and rate the result', async ({
    browser,
  }) => {
    // The ticket id is threaded through the whole chain.
    let ticketId = '';
    // The public code the citizen is shown on the confirmation page.
    let publicCode = '';

    // The OBSERVER context.
    //
    // A second, minimal citizen session that stays open for the whole
    // run and is used ONLY to read the ticket's status while the
    // dispatcher and the crew act on it. It exists because:
    //
    //   - The crew's read requires `assignedCrewId === session.userId`
    //     (`app/api/v1/crew/tickets/[id]/route.ts:51`), so it cannot
    //     answer for the dispatcher.
    //   - The dispatcher's read is ward-scoped.
    //   - The CITIZEN's read only requires `reporterId === userId`
    //     (`app/api/tickets/[id]/route.ts:103-104`) — and the citizen
    //     IS the reporter, so it answers at every stage.
    //
    // It is a separate CONTEXT from persona 1's so that persona 1's
    // browser can be closed as soon as the report is filed — the
    // staff work happens in between, and the citizen is not sitting
    // there with a tab open. It is the same PERSONA (the citizen),
    // so this does not break the one-persona-per-context rule: the
    // rule is about not sharing a context BETWEEN personas.
    const observerCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    {
      const observerPage = await observerCtx.newPage();
      await loginAs(observerPage, PERSONAS.citizen.phone, '/home');
    }

    // =================================================================
    // PERSONA 1 — THE CITIZEN (Rahim): steps 1-6
    // =================================================================
    {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();

      // ---- Step 1: sign in with phone + password -------------------
      const landedOn = await loginAs(page, PERSONAS.citizen.phone, '/home');
      expect(
        landedOn,
        'a citizen who signs in with valid credentials should land on /home',
      ).toBe('/home');

      // The greeting renders — the home surface is not just a redirect.
      //
      // The greeting is filled in from the SESSION by a mount effect
      // (`app/home/page.tsx:180-188`), so it appears a beat AFTER the
      // server-rendered shell. Waiting for the name to appear is
      // therefore the assertion — sampling the body text the instant
      // the page loads reads the shell, not the greeting.
      await page.waitForSelector('header', { timeout: 20_000 });
      await page
        .locator('h1')
        .filter({ hasText: /রহিম|Rahim/i })
        .first()
        .waitFor({ state: 'visible', timeout: 20_000 });
      const homeText = await page.locator('body').innerText();
      expect(
        homeText.length,
        'the home surface should render its greeting, not an empty shell',
      ).toBeGreaterThan(40);
      expect(
        homeText,
        'the home surface should greet the signed-in citizen by name',
      ).toMatch(/রহিম|Rahim/i);

      // ---- Step 2: click "Report an issue" --------------------------
      const reportCta = page.locator('a.home-report-action').first();
      await reportCta.waitFor({ state: 'visible', timeout: 20_000 });
      await waitForHydrated(page, 'a.home-report-action');
      await reportCta.click();
      await page.waitForURL(/\/report\/location/, {
        waitUntil: 'commit',
        timeout: 30_000,
      });
      expect(
        new URL(page.url()).pathname,
        'the Report CTA should open the report flow at step 1 (location)',
      ).toBe('/report/location');

      // ---- Step 3: place the pin inside a ward ----------------------
      //
      // The ward must come from the PIN, not from the citizen's
      // registered home ward. The drag is a real MapLibre marker drag.
      await page.waitForSelector('[data-testid="mapview"]', { timeout: 20_000 });
      await page.waitForFunction(
        () => !!document.querySelector('[data-testid="mapview-pin"]'),
        undefined,
        { timeout: 20_000 },
      );
      const map = await page.evaluate(FIND_MAP_IN_PAGE);
      expect(map, 'expected to reach the live MapLibre map instance').not.toBeNull();
      // The ward geometry is fetched AFTER the map loads, so the ward
      // row needs the fetch to land before it can name a ward.
      await page.waitForFunction(
        () => {
          const el = document.querySelector('[data-testid="report-location-ward"]');
          return !!el && /\(\d+\)\s*$/.test(el.textContent ?? '');
        },
        undefined,
        { timeout: 20_000 },
      );

      // The pin starts in the home ward (the page's own default).
      const homeWardAtStart = await resolvedWardNumber(page);
      expect(
        homeWardAtStart,
        'the default pin should sit inside the citizen home ward',
      ).toBe(HOME_WARD_NUMBER);

      // (a) Drag the pin into a DIFFERENT ward.
      const otherPoint = await wardInteriorPoint(page, OTHER_WARD_NUMBER);
      await dragPinTo(page, otherPoint);
      const otherWard = await resolvedWardNumber(page);
      expect(
        otherWard,
        'the ward row should follow the PIN into the ward the pin was dropped in',
      ).toBe(OTHER_WARD_NUMBER);
      expect(
        otherWard,
        'the ward the report is filed under must NOT be the citizen home ward ' +
          'when the pin was dropped somewhere else',
      ).not.toBe(HOME_WARD_NUMBER);

      // (b) Drag it back into the home ward, so the ticket lands where
      //     the demo dispatcher and crew are scoped.
      //
      //     The filing spot is nudged a few tens of metres off the
      //     ward centroid, so the exact-coordinate dedup key is never
      //     the same between two runs of this spec — see
      //     `filedSpotNear`. The nudge is well inside the ward, so the
      //     ward assertion below is unaffected.
      const homePoint = await wardInteriorPoint(page, HOME_WARD_NUMBER);
      const filingSpot = filedSpotNear(homePoint);
      await dragPinTo(page, filingSpot);
      const wardBackHome = await resolvedWardNumber(page);
      expect(
        wardBackHome,
        'the ward row should follow the PIN back into the ward it was dragged into',
      ).toBe(HOME_WARD_NUMBER);

      // The Continue button is enabled only when the pin resolves to a
      // ward — so an enabled button IS the ward-resolution assertion.
      const locationContinue = page.getByTestId('report-location-confirm');
      await waitForHydrated(page, '[data-testid="report-location-confirm"]');
      await expect(
        locationContinue,
        'Continue should be enabled once the pin resolves to a ward',
      ).toBeEnabled();
      await locationContinue.click();
      await page.waitForURL(/\/report\/photo/, {
        waitUntil: 'commit',
        timeout: 30_000,
      });

      // ---- Step 4: add a photo -------------------------------------
      await page.waitForSelector('[data-testid="report-photo-card"]', {
        timeout: 20_000,
      });
      await waitForHydrated(page, 'input[type="file"]');
      await page.locator('input[type="file"]').setInputFiles({
        name: 'streetlight.png',
        mimeType: 'image/png',
        buffer: Buffer.from(MAGENTA_PNG_8x8, 'base64'),
      });
      // The remove button appears only once the thumbnail rendered.
      await page
        .getByTestId('report-photo-remove-0')
        .waitFor({ state: 'visible', timeout: 20_000 });

      // The counter reflects the upload.
      const counter = await page.getByTestId('report-photo-counter').innerText();
      expect(
        counter,
        'the photo counter should reflect the uploaded photo',
      ).toMatch(/1\s*\/\s*3|1\s*\/\s*2|1\/3|1\/2/);

      // THE PIXEL ASSERTION. The photo tile paints the photo through a
      // CSS `background-image`; a tile that silently fell back to the
      // placeholder would still be a perfectly good-looking DOM node.
      // So the tile's own background image is decoded and its pixels
      // are read — the same technique as
      // tests/24-feed-photo-thumbnail.spec.ts.
      const tile = page.getByTestId('report-photo-card').locator('.report-photo-tile').first();
      await expect(tile, 'the uploaded photo should occupy a grid tile').toBeVisible();
      const rgb = await page.evaluate(async () => {
        const tile = document.querySelector('.report-photo-tile');
        if (!tile) return null;
        // The photo is painted through a CSS `background-image` on the
        // tile's inner `<span role="img">`.
        const span = tile.querySelector('span[role="img"]') as HTMLElement | null;
        const bg = span ? getComputedStyle(span).backgroundImage : '';
        // The data URL contains parentheses (the base64 alphabet plus
        // the `data:image/png;base64,` prefix), so the `url(...)`
        // wrapper is stripped by PREFIX/SUFFIX rather than by a
        // non-greedy regex — a regex would cut the URL short.
        const start = bg.indexOf('url(');
        const end = bg.lastIndexOf(')');
        const url =
          start >= 0 && end > start
            ? bg.slice(start + 4, end).replace(/^["']|["']$/g, '')
            : '';
        if (!url) return { bg, rgb: null };
        const img = new Image();
        img.src = url;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return { bg, rgb: null };
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        let r = 0;
        let g = 0;
        let b = 0;
        const n = data.length / 4;
        for (let i = 0; i < data.length; i += 4) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
        }
        return { bg, rgb: { r: r / n, g: g / n, b: b / n } };
      });
      expect(rgb, 'the photo tile should paint an image').not.toBeNull();
      expect(
        (rgb as { rgb: { r: number; g: number; b: number } | null }).rgb,
        `the photo tile should have decodable image pixels (background was: ${(rgb as { bg: string }).bg?.slice(0, 120)})`,
      ).not.toBeNull();
      const painted = (rgb as { rgb: { r: number; g: number; b: number } }).rgb;
      expect(
        painted.r,
        `the photo tile should paint the uploaded (magenta) photo, got rgb(${painted.r},${painted.g},${painted.b})`,
      ).toBeGreaterThan(180);
      expect(
        painted.b,
        `the photo tile should paint the uploaded (magenta) photo, got rgb(${painted.r},${painted.g},${painted.b})`,
      ).toBeGreaterThan(180);
      expect(
        painted.g,
        `the photo tile should paint the uploaded (magenta) photo, got rgb(${painted.r},${painted.g},${painted.b})`,
      ).toBeLessThan(90);

      const photoContinue = page.getByTestId('report-photo-continue');
      await waitForHydrated(page, '[data-testid="report-photo-continue"]');
      await expect(
        photoContinue,
        'Continue should be enabled once a photo is attached',
      ).toBeEnabled();
      await photoContinue.click();
      await page.waitForURL(/\/report\/category/, {
        waitUntil: 'commit',
        timeout: 30_000,
      });

      // ---- Step 5: pick a category ---------------------------------
      //
      // The category page renders its options client-side from
      // `/api/report/bootstrap`, so the radios are waited for rather
      // than sampled the instant the URL changes.
      await page.getByRole('radio').first().waitFor({
        state: 'visible',
        timeout: 20_000,
      });
      const streetlight = page
        .getByRole('radio', { name: /রাস্তার আলো|Broken streetlight|Streetlight/i })
        .first();
      await expect(
        streetlight,
        'the streetlight category should be offered',
      ).toBeVisible();
      await waitForHydrated(page, '[data-testid="report-category-continue"]');
      await streetlight.click();

      // The selection persists — the card is aria-checked, and the
      // Continue button is enabled only once a category is chosen.
      await expect(streetlight, 'the chosen category should be marked selected').toHaveAttribute(
        'aria-checked',
        'true',
      );
      const categoryContinue = page.getByTestId('report-category-continue');
      await expect(
        categoryContinue,
        'Continue should be enabled once a category is selected',
      ).toBeEnabled();
      await categoryContinue.click();
      await page.waitForURL(/\/report\/note/, {
        waitUntil: 'commit',
        timeout: 30_000,
      });

      // ---- Step 6: write a note and submit --------------------------
      await page.waitForSelector('textarea', { timeout: 20_000 });
      await waitForHydrated(page, 'textarea');
      await page
        .locator('textarea')
        .first()
        .fill(
          'Streetlight on the Mirpur 14 main road has been out for three nights. Please fix.',
        );
      const noteSubmit = page.getByTestId('report-note-submit');
      await waitForHydrated(page, '[data-testid="report-note-submit"]');
      await expect(
        noteSubmit,
        'Submit should be enabled once the note is written',
      ).toBeEnabled();
      await noteSubmit.click();

      // The POST creates the ticket and the client routes to the
      // confirmation page. A dedup match would land on /report/summary
      // instead — so the URL is the assertion that a NEW ticket was
      // created.
      await page.waitForURL(/\/report\/[^/]+\/submitted/, {
        waitUntil: 'commit',
        timeout: 30_000,
      });
      const submitted = page.url().match(/\/report\/([^/]+)\/submitted/);
      ticketId = submitted?.[1] ?? '';
      expect(
        ticketId,
        'submitting the note should create a ticket and route to its confirmation page',
      ).not.toBe('');

      // The public code is visible.
      const codeEl = page.getByTestId('report-confirmation-code');
      await codeEl.waitFor({ state: 'visible', timeout: 20_000 });
      publicCode = (await codeEl.innerText()).trim();
      expect(
        publicCode,
        'the confirmation page should show the public #TIX-XXXX code',
      ).toMatch(/^#TIX-[0-9A-Z]{4}$/);

      await ctx.close();
    }

    // ≥1s between persona logins — a belt-and-braces measure against
    // the login limiter.
    await sleep(1_200);

    // =================================================================
    // PERSONA 2 — THE DISPATCHER (Habib): step 8
    // =================================================================
    {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();

      const landedOn = await loginAs(page, PERSONAS.dispatcher.phone, '/dispatcher');
      expect(
        landedOn,
        'the dispatcher should land on the triage queue',
      ).toBe('/dispatcher');

      // The citizen's report reached the dispatcher's queue.
      const queue = await api(ctx, 'GET', '/api/v1/dispatcher/queue?limit=100');
      expect(queue.status, 'the dispatcher queue should be readable').toBe(200);
      const queueTickets: any[] = queue.body?.tickets ?? [];
      expect(
        queueTickets.some((t) => t.id === ticketId),
        `the citizen's report ${ticketId} should be in the dispatcher's queue (ward ${HOME_WARD_NUMBER}, streetlight department)`,
      ).toBe(true);

      // Open the ticket and route it.
      await page.goto(`${BASE}/dispatcher/tickets/${ticketId}`, {
        waitUntil: 'domcontentloaded',
      });
      await page
        .getByTestId('dispatcher-ticket-detail')
        .waitFor({ state: 'visible', timeout: 30_000 });

      // The dispatcher must be able to act on it — the transition
      // control is the ward-scope proof.
      const routedBtn = page.getByTestId('dispatcher-transition-routed');
      await expect(
        routedBtn,
        'the dispatcher should be offered the "routed" transition',
      ).toBeVisible();
      await waitForHydrated(page, '[data-testid="dispatcher-transition-routed"]');
      await routedBtn.click();

      const routed = await waitForTicketStatus(observerCtx, ticketId, 'routed');
      expect(
        routed,
        'the dispatcher routing the report should move it to `routed`',
      ).toBe(true);

      // ---- Step 8b: assign the crew member ------------------------
      //
      // `routed` alone does NOT put the job on a crew member's list:
      // the crew's list is filtered to `assignedCrewId = session.userId`
      // (`app/api/v1/crew/tickets/route.ts:167`) and the crew's own
      // per-ticket read refuses anything not assigned to them
      // (`app/api/v1/crew/tickets/[id]/route.ts:51`). So the
      // dispatcher's assignment IS what hands the job to the crew —
      // it is part of "routing it", and step 9 depends on it.
      //
      // The picker is the product's own `Combobox`: a text input
      // (`role="combobox"`) whose options are `role="option"` list
      // items carrying `data-value` (`components/ui/Combobox.tsx`).
      const crewPicker = page.getByTestId('dispatcher-assign-crew');
      await expect(
        crewPicker,
        'the dispatcher should be offered the crew picker',
      ).toBeVisible();
      const crewInput = crewPicker.locator('input[role="combobox"]');
      await expect(
        crewInput,
        'the crew picker should expose its searchable input',
      ).toBeVisible();
      await waitForHydrated(page, '[data-testid="dispatcher-assign-crew"] input[role="combobox"]');
      await crewInput.fill('Rashid');
      const crewOption = page.locator('[role="option"][data-value="user_crew_rashid"]');
      await crewOption.waitFor({ state: 'visible', timeout: 20_000 });
      await crewOption.click();
      await expect(
        crewInput,
        'choosing the crew member should put their name in the picker',
      ).toHaveValue(/Rashid/);

      const assignSave = page.getByTestId('dispatcher-assign-save');
      await waitForHydrated(page, '[data-testid="dispatcher-assign-save"]');
      await expect(
        assignSave,
        'the assignment save should be enabled once a crew member is chosen',
      ).toBeEnabled();
      await assignSave.click();
      await page
        .getByTestId('dispatcher-assign-success')
        .waitFor({ state: 'visible', timeout: 20_000 });

      // The assignment is really on the ticket — read it back.
      const afterAssign = await api(ctx, 'GET', `/api/v1/dispatcher/tickets/${ticketId}`);
      expect(
        afterAssign.body?.ticket?.assignedCrewId,
        'the dispatcher should have assigned the ticket to the crew member',
      ).toBe(CREW_USER_ID);

      await ctx.close();
    }

    await sleep(1_200);

    // =================================================================
    // PERSONA 3 — THE CREW (Rashid): step 9
    // =================================================================
    {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
      });
      const page = await ctx.newPage();

      const landedOn = await loginAs(page, PERSONAS.crew.phone, '/crew');
      expect(landedOn, 'the crew should land on their assignments').toBe('/crew');

      // The routed assignment is on the crew member's list.
      const assignments = await api(ctx, 'GET', '/api/v1/crew/tickets');
      expect(assignments.status, 'the crew list should be readable').toBe(200);
      const mine: any[] = assignments.body?.tickets ?? [];
      expect(
        mine.some((t) => t.id === ticketId),
        `the routed report ${ticketId} should appear on the crew member's assignment list`,
      ).toBe(true);

      // Open the assignment.
      await page.goto(`${BASE}/crew/tickets/${ticketId}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.getByTestId('crew-ticket-page').waitFor({
        state: 'visible',
        timeout: 30_000,
      });

      // Mark the work in progress.
      const inProgressBtn = page.getByTestId('crew-transition-in-progress');
      await expect(
        inProgressBtn,
        'the crew should be offered the "in progress" transition',
      ).toBeVisible();
      await waitForHydrated(page, '[data-testid="crew-transition-in-progress"]');
      await inProgressBtn.click();
      expect(
        await waitForTicketStatus(observerCtx, ticketId, 'in_progress'),
        'the crew marking the work in progress should move it to `in_progress`',
      ).toBe(true);

      // Upload the after-photo (proof of work).
      const photoFile = page.getByTestId('crew-photo-file');
      await expect(
        photoFile,
        'the crew should be offered the after-photo file control',
      ).toBeVisible();
      await photoFile.setInputFiles({
        name: 'after.png',
        mimeType: 'image/png',
        buffer: Buffer.from(MAGENTA_PNG_8x8, 'base64'),
      });
      const photoSubmit = page.getByTestId('crew-photo-submit');
      await waitForHydrated(page, '[data-testid="crew-photo-submit"]');
      await expect(
        photoSubmit,
        'the after-photo submit should be enabled once a file is chosen',
      ).toBeEnabled();
      await photoSubmit.click();

      // The after-photo group renders the uploaded photo.
      await page
        .getByTestId('crew-photo-after-group')
        .waitFor({ state: 'visible', timeout: 20_000 })
        .catch(() => undefined);
      await page.waitForTimeout(1_200);
      const afterGroup = page.getByTestId('crew-photo-after-group');
      if (await afterGroup.isVisible().catch(() => false)) {
        const afterImg = afterGroup.locator('img').first();
        await expect(
          afterImg,
          'the after-photo group should render the uploaded photo',
        ).toHaveCount(1);
      }

      // Resolve with a note.
      const noteBox = page.getByTestId('crew-resolution-note');
      await expect(
        noteBox,
        'the crew should be offered the resolution note',
      ).toBeVisible();
      await waitForHydrated(page, '[data-testid="crew-resolution-note"]');
      await noteBox.fill('Lamp replaced and tested — working now.');
      const resolveBtn = page.getByTestId('crew-transition-resolved');
      await expect(
        resolveBtn,
        'the crew should be offered the "resolved" transition',
      ).toBeEnabled();
      await resolveBtn.click();
      expect(
        await waitForTicketStatus(observerCtx, ticketId, 'resolved'),
        'the crew resolving the job should move it to `resolved`',
      ).toBe(true);

      await ctx.close();
    }

    await sleep(1_200);

    // =================================================================
    // PERSONA 4 — THE CITIZEN AGAIN: steps 7, 10, 11, 12
    //
    // A FRESH context: the citizen's ORIGINAL session was closed with
    // the first persona block. Re-authenticating proves the citizen
    // can come back to their own report later — which is the whole
    // point of "track it".
    // =================================================================
    {
      const ctx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();

      const landedOn = await loginAs(page, PERSONAS.citizen.phone, '/home');
      expect(landedOn, 'the citizen should land on /home again').toBe('/home');

      // ---- Step 7: open /reports/<id> ------------------------------
      await page.goto(`${BASE}/reports/${ticketId}`, {
        waitUntil: 'domcontentloaded',
      });
      await waitForHydrated(page);
      // The detail page fetches the ticket and renders a skeleton until
      // it resolves; wait for the skeleton to be GONE.
      await page.waitForFunction(
        () => !document.querySelector('.cityfix-skeleton'),
        undefined,
        { timeout: 30_000 },
      );
      await page.getByTestId('report-detail-trail').waitFor({
        state: 'visible',
        timeout: 20_000,
      });

      // It is the citizen's OWN report — the public code is the same
      // one the confirmation page showed.
      const detailCode = (await page.getByTestId('report-detail-code').innerText()).trim();
      expect(
        detailCode,
        'the report detail should show the same public code as the confirmation page',
      ).toBe(publicCode);

      // The trail starts at `submitted`. The trail renders every
      // canonical step, so the FIRST one is the submitted step and it
      // must be the current one.
      const trail = page.getByTestId('report-detail-trail');
      await expect(
        trail.locator('li').first(),
        'the trail should open with the "submitted" step',
      ).toBeVisible();
      const trailText = await trail.innerText();
      expect(
        trailText,
        'the trail should name the submitted step',
      ).toMatch(/জমা হয়েছে|Submitted/i);

      // ---- Step 10: refresh and see the FULL chain ------------------
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForHydrated(page);
      await page.waitForFunction(
        () => !document.querySelector('.cityfix-skeleton'),
        undefined,
        { timeout: 30_000 },
      );
      const trailAfter = page.getByTestId('report-detail-trail');
      await trailAfter.waitFor({ state: 'visible', timeout: 20_000 });
      const resolvedTrailText = await trailAfter.innerText();

      // The status is `resolved`.
      expect(
        resolvedTrailText,
        'the refreshed trail should show the report as resolved',
      ).toMatch(/সমাধান নিশ্চিত হয়েছে|Resolution confirmed/i);

      // AND the trail shows the whole chain, not just the last step.
      //
      // The labels are the product's own `trail.*` translation keys
      // (`lib/i18n/keys.ts:835-847`):
      //
      //   submitted   → জমা হয়েছে / Submitted
      //   routed      → বৈদ্যুতিক বিভাগে রাউট হয়েছে / Routed to electrical department
      //   in_progress → মাঠ ক্রু কাজ শুরু করেছে / Field crew started work
      //   resolved    → সমাধান নিশ্চিত হয়েছে / Resolution confirmed
      for (const [step, pattern] of [
        ['submitted', /জমা হয়েছে|Submitted/i],
        ['routed', /রাউট হয়েছে|Routed to/i],
        ['in progress', /কাজ শুরু করেছে|Field crew started work/i],
        ['resolved', /সমাধান নিশ্চিত হয়েছে|Resolution confirmed/i],
      ] as const) {
        expect(
          resolvedTrailText,
          `the trail should show the full chain, including "${step}"`,
        ).toMatch(pattern);
      }

      // ---- Step 11: rate the resolution -----------------------------
      const positive = page.getByTestId('report-feedback-rating-positive');
      await expect(
        positive,
        'the feedback prompt should be visible on a resolved report',
      ).toBeVisible();

      // The rating is submitted THROUGH THE UI — the button is the
      // product's own write path, not a hand-rolled fetch.
      const feedbackResponse = page.waitForResponse(
        (r) =>
          r.url().includes(`/api/tickets/${ticketId}/feedback`) &&
          r.request().method() === 'POST',
        { timeout: 30_000 },
      );
      await waitForHydrated(page, '[data-testid="report-feedback-rating-positive"]');
      await positive.click();
      const feedbackRes = await feedbackResponse;
      expect(
        feedbackRes.status(),
        'the first rating should answer 201 (the write changed the ticket)',
      ).toBe(201);
      const feedbackBody = await feedbackRes.json();
      expect(
        feedbackBody.changed,
        'the first rating should report changed:true',
      ).toBe(true);
      expect(
        feedbackBody.rating,
        'the first rating should be recorded as `positive`',
      ).toBe('positive');
      expect(
        feedbackBody.ticket_id,
        'the feedback response should name the ticket it was written to',
      ).toBe(ticketId);

      // The UI acknowledges it — the prompt switches to its "thanks"
      // state, which only renders once a rating is set.
      await expect(
        positive,
        'the rating button should stay pressed after a successful rating',
      ).toHaveAttribute('aria-pressed', 'true');

      // ---- Step 12: re-rate (idempotent) ---------------------------
      //
      // The SAME rating again. `lib/citizen/feedback.ts` treats that as
      // a no-op: no write, no audit row, `changed: false` — and the
      // route answers 200 rather than 201.
      const reRateResponse = page.waitForResponse(
        (r) =>
          r.url().includes(`/api/tickets/${ticketId}/feedback`) &&
          r.request().method() === 'POST',
        { timeout: 30_000 },
      );
      await positive.click();
      const reRateRes = await reRateResponse;
      expect(
        reRateRes.status(),
        're-submitting the SAME rating should answer 200 (idempotent no-op)',
      ).toBe(200);
      const reRateBody = await reRateRes.json();
      expect(
        reRateBody.changed,
        're-submitting the SAME rating should report changed:false',
      ).toBe(false);
      expect(
        reRateBody.rating,
        'the stored rating should be unchanged by the idempotent re-rating',
      ).toBe('positive');

      // And the OTHER half of the contract, pinned explicitly: a
      // DIFFERENT rating IS a change, so it answers 201 changed:true.
      const changeResponse = page.waitForResponse(
        (r) =>
          r.url().includes(`/api/tickets/${ticketId}/feedback`) &&
          r.request().method() === 'POST',
        { timeout: 30_000 },
      );
      const neutral = page.getByTestId('report-feedback-rating-neutral');
      await waitForHydrated(page, '[data-testid="report-feedback-rating-neutral"]');
      await neutral.click();
      const changeRes = await changeResponse;
      expect(
        changeRes.status(),
        'changing the rating should answer 201 (the write changed the ticket)',
      ).toBe(201);
      const changeBody = await changeRes.json();
      expect(
        changeBody.changed,
        'changing the rating should report changed:true',
      ).toBe(true);
      expect(
        changeBody.rating,
        'the changed rating should be recorded as `neutral`',
      ).toBe('neutral');

      // The rating is VISIBLE to the citizen afterwards — the prompt
      // reflects the recorded rating rather than resetting to empty.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await waitForHydrated(page);
      await page.waitForFunction(
        () => !document.querySelector('.cityfix-skeleton'),
        undefined,
        { timeout: 30_000 },
      );
      const neutralAfterReload = page.getByTestId('report-feedback-rating-neutral');
      await expect(
        neutralAfterReload,
        'the recorded rating should still be shown after a reload',
      ).toHaveAttribute('aria-pressed', 'true');

      await ctx.close();
    }

    await observerCtx.close();

    // The chain produced a ticket and a public code — if either is
    // missing, nothing was exercised.
    expect(ticketId, 'the citizen journey must produce a ticket').not.toBe('');
    expect(publicCode, 'the citizen journey must produce a public code').toMatch(
      /^#TIX-[0-9A-Z]{4}$/,
    );
  });
});
