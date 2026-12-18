/**
 * Playwright route spec — the WARD MOSAIC ON THE STAFF MAPS.
 *
 * (tests/37-staff-ward-layers.spec.ts)
 *
 * The citizen's report-location map has drawn the city's ward
 * boundaries since 2026-11-18 — one filled, outlined polygon per
 * ward, with the ward's NUMBER on a disc. The STAFF maps did not:
 * `/dispatcher`, `/dispatcher/map`, `/crew`, `/crew/map` and
 * `/admin` all showed a bare basemap with pins on it.
 *
 * That is a real gap, not a cosmetic one. A dispatcher looking at
 * a map of pins could not see which WARD any pin belonged to, so
 * "reassign this to Ward 19" had nothing on screen to point at —
 * and the ward is the authorisation boundary for the work
 * (`project_ward_is_auth_boundary`): a ticket in the wrong ward
 * disappears from every list.
 *
 * WHY THIS SPEC IS SHAPED THE WAY IT IS
 * ------------------------------------
 * A layer that "exists in the style" can still render NOTHING.
 * That is not a hypothetical: the report map's ward-number
 * labels were invisible for a long time because the `text-field`
 * was a `concat` expression that produced no glyphs, and the
 * offset was in pixels when MapLibre wanted ems. Both failed
 * SILENTLY — no error, no typecheck failure, no lint error.
 *
 * So this spec asserts on RENDERED PIXELS, not on the presence of
 * a layer id:
 *
 *   1. the ward source has features (the data arrived), and
 *   2. those features project to on-screen positions INSIDE the
 *      map container — i.e. the geometry was actually drawn.
 *
 * A `queryRenderedFeatures` check is the other half: it asks
 * MapLibre what it DREW, which is the only way to catch a layer
 * that is present but invisible.
 */

import { test, expect, request as pwRequest, APIRequestContext, Page } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const VIEWPORT = { width: 1440, height: 900 };

/**
 * The MapLibre instance, reached through the React fiber tree.
 *
 * This body is INJECTED into the page — via `page.evaluate` for the
 * assertions and via `page.waitForFunction` for the polling wait —
 * so it must be self-contained: no closure over anything outside the
 * function. It is the same walk `tests/08-report-location-map-light.spec.ts`
 * uses, generalised over the map container's test id.
 *
 * WHY IT IS A STRING AND NOT A FUNCTION
 * -------------------------------------
 * The polling wait needs to run the walk INSIDE `waitForFunction`,
 * and `page.waitForFunction` serialises its callback — it cannot
 * close over a module-scope function. The usual workaround is to
 * pass the function's source text and rebuild it in the page.
 *
 * If the source text came from `SomeFn.toString()`, the text would
 * be whatever the COMPILER emitted — which today strips the type
 * annotations, but would silently become invalid JavaScript the day
 * the function used a syntax the compiler preserves. That failure
 * would surface as an opaque `new Function` error inside the page,
 * far from the cause.
 *
 * So the walk is authored as a plain-JavaScript STRING, and the
 * typed local function is built FROM that string. One source of
 * truth, and the injected text is plain JS by construction rather
 * than by accident.
 */
const FIND_MAP_SOURCE = `
function findCityfixMap(testId) {
  var el = document.querySelector('[data-testid="' + testId + '"]');
  if (!el) return null;
  var fiberKey = Object.keys(el).find(function (k) {
    return k.indexOf('__reactFiber') === 0;
  });
  if (!fiberKey) return null;
  var root = el[fiberKey];
  var found = { map: null };
  var seen = new Set();
  var hops = 0;
  function visit(node) {
    if (!node || found.map || hops > 400) return false;
    hops += 1;
    if (seen.has(node)) return false;
    seen.add(node);
    var f = node;
    if (f.stateNode && typeof f.stateNode.getLayoutProperty === 'function') {
      found.map = f.stateNode;
      return true;
    }
    var hook = f.memoizedState;
    var guard = 0;
    while (hook && guard < 60) {
      var value = hook.memoizedState;
      if (value && typeof value === 'object') {
        var current = value.current;
        if (
          current &&
          typeof current === 'object' &&
          typeof current.getLayoutProperty === 'function'
        ) {
          found.map = current;
          return true;
        }
      }
      hook = hook.next;
      guard += 1;
    }
    return visit(f.return) || visit(f.child) || visit(f.sibling);
  }
  visit(root);
  var map = found.map;
  if (!map || typeof map.getLayoutProperty !== 'function') return null;
  window.__cityfixMap = map;
  return map;
}
`;

async function devLogin(
  ctx: APIRequestContext,
  role: 'citizen' | 'dispatcher' | 'crew' | 'admin',
) {
  return ctx.post(`${BASE}/api/dev/login?role=${role}`, {
    maxRedirects: 0,
    failOnStatusCode: false,
  });
}

async function forceLightTheme(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('cityfix.preferred_appearance.v1', 'light');
      window.localStorage.setItem('cityfix.preferred_language.v1', 'en');
    } catch {}
  });
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * Assert that the map under `testId` draws the ward mosaic.
 *
 * The three checks, in order of what they catch:
 *
 *   1. THE SOURCE HAS FEATURES. A ward source with zero features
 *      means the geojson fetch never landed — the layers exist and
 *      the map is empty of wards. This is the failure mode the
 *      "fetch resolves after the map's load event" bug produces.
 *
 *   2. THE BOUNDARY LAYER RENDERED FEATURES. Asking MapLibre what
 *      it DREW, which is the only way to catch a layer that is
 *      present in the style but invisible on screen.
 *
 *   3. THE WARD NUMBERS RENDERED. The discs with the ward numbers
 *      are a separate point source, and they have failed
 *      independently of the polygons before (the `concat`
 *      text-field that produced no glyphs).
 */
async function expectWardMosaic(page: Page, testId: string) {
  // Re-walk the fiber tree for the CURRENT instance. The map can be
  // REPLACED when React re-renders (the crew dashboard re-renders
  // when its tickets land), so a map captured earlier in the test
  // may no longer be the one on screen.
  //
  // The walk is rebuilt from `FIND_MAP_SOURCE` inside the page —
  // `page.evaluate` serialises its callback, so it cannot close
  // over the module-scope source string.
  const map = await page.evaluate(
    ({ id, source }) => {
      // eslint-disable-next-line no-new-func
      const find = new Function(`${source}; return findCityfixMap;`)() as (
        testId: string,
      ) => unknown;
      return find(id) ? true : null;
    },
    { id: testId, source: FIND_MAP_SOURCE },
  );
  expect(map, `expected to reach the MapLibre instance for ${testId}`).not.toBeNull();

  // Wait for MapLibre to have actually DRAWN the wards.
  //
  // A source holding features is NOT the same as the layers having
  // rendered: `queryRenderedFeatures` reports what is in the
  // current viewport right now, and the first frames after the
  // geojson lands can be empty while the style is still settling.
  // Sampling once produced a flaky failure — the CI screenshot
  // showed the ward mosaic painted correctly while the assertion
  // read 0.
  //
  // So the report is taken by a POLLING wait that returns once both
  // the boundaries and the ward-number discs have drawn. The final
  // sample is what the assertions below read.
  const report = await page.evaluate(
    ({ id, source: src }) => {
      // eslint-disable-next-line no-new-func
      const find = new Function(`${src}; return findCityfixMap;`)() as (
        testId: string,
      ) => unknown;

      return new Promise<{
        featureCount: number;
        renderedBoundaries: number;
        renderedLabels: number;
        canvasWidth: number;
        canvasHeight: number;
      } | null>((resolve) => {
        const deadline = Date.now() + 20_000;
        const tick = () => {
          // Re-walk each tick: the map instance is replaced when
          // React re-renders, and a stale instance would never
          // report the render.
          find(id);
          const map = (window as unknown as {
            __cityfixMap?: {
              getSource?: (sid: string) => unknown;
              queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[];
              getCanvas?: () => { width: number; height: number };
            };
          }).__cityfixMap;
          if (!map) {
            if (Date.now() > deadline) return resolve(null);
            return setTimeout(tick, 100);
          }

          const source = map.getSource?.('ward-boundaries') as
            | { _data?: { features?: unknown[] } }
            | undefined;
          const featureCount = source?._data?.features?.length ?? 0;
          const renderedBoundaries =
            map.queryRenderedFeatures?.({ layers: ['ward-boundaries-line'] })
              ?.length ?? 0;
          const renderedLabels =
            map.queryRenderedFeatures?.({ layers: ['ward-labels-label-disc'] })
              ?.length ?? 0;
          const canvas = map.getCanvas?.();

          if (
            renderedBoundaries > 0 &&
            renderedLabels > 0 &&
            featureCount > 0
          ) {
            return resolve({
              featureCount,
              renderedBoundaries,
              renderedLabels,
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
            });
          }
          if (Date.now() > deadline) {
            // Timed out — resolve with the last sample so the
            // assertions report WHICH part was zero, rather than
            // a bare timeout with no numbers.
            return resolve({
              featureCount,
              renderedBoundaries,
              renderedLabels,
              canvasWidth: canvas?.width ?? 0,
              canvasHeight: canvas?.height ?? 0,
            });
          }
          setTimeout(tick, 100);
        };
        tick();
      });
    },
    { id: testId, source: FIND_MAP_SOURCE },
  );

  expect(report, 'expected the map instance to be published on window').not.toBeNull();
  const r = report!;

  // 1. The data arrived.
  expect(
    r.featureCount,
    'expected the ward-boundaries source to hold features — the ward ' +
      'geojson fetch did not land (the layers would exist and draw nothing)',
  ).toBeGreaterThan(0);

  // 2. The boundaries were actually DRAWN.
  expect(
    r.renderedBoundaries,
    'expected the ward boundary layer to have rendered features — the ' +
      'layer exists in the style but is invisible',
  ).toBeGreaterThan(0);

  // 3. The ward numbers were actually DRAWN.
  expect(
    r.renderedLabels,
    'expected the ward-number discs to have rendered features — a ward ' +
      'label source with no glyphs is the silent failure this spec exists for',
  ).toBeGreaterThan(0);
}

test.describe('Staff maps draw the city ward mosaic', () => {
  /**
   * Log in over an API context and mirror the cookie onto the
   * page's own context.
   *
   * `pwRequest.newContext()` is an API context — it has no
   * `newPage()`. The page comes from the `page` fixture, and the
   * session cookie is copied across with `addCookies`.
   */
  async function loginPage(page: Page, role: 'citizen' | 'dispatcher' | 'crew' | 'admin') {
    const ctx = await pwRequest.newContext();
    const login = await devLogin(ctx, role);
    expect(login.status()).toBe(303);
    const cookies = await ctx.storageState();
    if (cookies.cookies.length > 0) {
      await page.context().addCookies(cookies.cookies);
    }
    await ctx.dispose();
  }

  /**
   * Wait for the ward geojson to land.
   *
   * The ward layers are created on the map's `load` event, and the
   * geojson fetch resolves AFTER that — so the layers are created
   * empty and filled in when the data arrives. Waiting for the
   * map container is not enough; the SOURCE must have features.
   *
   * WHY THE FIBER WALK IS REPEATED ON EVERY POLL
   * ---------------------------------------------
   * `/crew` mounts the map CONDITIONALLY:
   *
   *   {mapPins.length > 0 ? <CityActivityMap …/> : <div className="crew-map-loading" />}
   *
   * so the map component does not exist until the crew's tickets
   * have loaded. A walk that runs ONCE can therefore land on the
   * placeholder fiber — publishing no map at all — and the poll
   * that follows would then wait on a frozen (or absent) instance
   * until it times out, even though the ward mosaic was drawn
   * correctly on screen the whole time.
   *
   * Re-walking on each poll makes the wait tolerant of that: the
   * walk finds whichever instance is CURRENT, and the poll only
   * succeeds once the live one holds ward features. The walk is
   * cheap (it is a bounded tree traversal) and the poll interval
   * is 100ms, so the cost is negligible.
   */
  async function waitForWardData(page: Page, testId: string) {
    // Wait for the CONTAINER to exist and be fiber-attached first —
    // without a container there is nothing to walk.
    await page.waitForSelector(`[data-testid="${testId}"]`, { timeout: 20_000 });

    // Now poll, re-walking the fiber tree on each attempt, until the
    // LIVE map instance holds ward features.
    await page.waitForFunction(
      ({ id, source }) => {
        // The walk is rebuilt from source text because
        // `page.waitForFunction` serialises its callback and cannot
        // close over the module-scope `FIND_MAP_SOURCE`.
        // eslint-disable-next-line no-new-func
        const find = new Function(`${source}; return findCityfixMap;`)() as (
          testId: string,
        ) => unknown;
        const map = find(id) as
          | { getSource?: (sid: string) => unknown }
          | null;
        if (!map || typeof map.getSource !== 'function') return false;
        const wardSource = map.getSource('ward-boundaries') as
          | { _data?: { features?: unknown[] } }
          | undefined;
        return (wardSource?._data?.features?.length ?? 0) > 0;
      },
      { id: testId, source: FIND_MAP_SOURCE },
      { timeout: 30_000, polling: 100 },
    );
  }

  test('the dispatcher MAP page draws the ward boundaries and their numbers', async ({
    page,
  }) => {
    await loginPage(page, 'dispatcher');
    await page.setViewportSize(VIEWPORT);
    await forceLightTheme(page);
    await page.goto(`${BASE}/dispatcher/map`, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('[data-testid="dispatcher-map"]', { timeout: 20_000 });
    await waitForWardData(page, 'dispatcher-map');

    await expectWardMosaic(page, 'dispatcher-map');
  });

  test('the dispatcher DASHBOARD draws the ward boundaries and their numbers', async ({
    page,
  }) => {
    await loginPage(page, 'dispatcher');
    await page.setViewportSize(VIEWPORT);
    await forceLightTheme(page);
    await page.goto(`${BASE}/dispatcher`, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('[data-testid="city-activity-map"]', { timeout: 20_000 });
    await waitForWardData(page, 'city-activity-map');

    await expectWardMosaic(page, 'city-activity-map');
  });

  test('the CREW dashboard draws the ward boundaries and their numbers', async ({
    page,
  }) => {
    await loginPage(page, 'crew');
    await page.setViewportSize(VIEWPORT);
    await forceLightTheme(page);
    await page.goto(`${BASE}/crew`, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('[data-testid="city-activity-map"]', { timeout: 20_000 });
    await waitForWardData(page, 'city-activity-map');

    await expectWardMosaic(page, 'city-activity-map');
  });

  test('the ADMIN dashboard draws the ward boundaries and their numbers', async ({
    page,
  }) => {
    await loginPage(page, 'admin');
    await page.setViewportSize(VIEWPORT);
    await forceLightTheme(page);
    await page.goto(`${BASE}/admin`, { waitUntil: 'domcontentloaded' });

    await page.waitForSelector('[data-testid="city-activity-map"]', { timeout: 20_000 });
    await waitForWardData(page, 'city-activity-map');

    await expectWardMosaic(page, 'city-activity-map');
  });
});
