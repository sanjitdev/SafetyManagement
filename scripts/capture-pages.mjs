/**
 * capture-pages.mjs — the ONE canonical screenshot sweep.
 *
 * Usage:
 *   node scripts/capture-pages.mjs [--only <substring>] [--keep-open]
 *
 * ── What this replaces ────────────────────────────────────────────
 *
 * Three older generators each covered part of the product and none
 * covered all of it:
 *
 *   - `ui-audit.mjs`        32 of 38 routes. Logs in through
 *                          `POST /api/dev/login?role=<role>` — a
 *                          dev-store shortcut that BYPASSES the real
 *                          auth path and cannot reach the citizen
 *                          report flow's later steps.
 *   - `capture-slides.mjs`  15 pages, and writes to
 *                          `presentation/screenshots/`, a directory
 *                          that no longer exists.
 *   - `scripts/screenshot-walk.mjs`  a walkthrough, not an inventory.
 *
 * This script covers every route in `finalize.md` Appendix A, under
 * the role that owns it, at desktop AND mobile, in light AND dark for
 * the primary surfaces.
 *
 * ── The rules this script follows ─────────────────────────────────
 *
 *   - REAL AUTH. `POST /api/v1/auth/login` with the seeded personas
 *     and the real password. The login limiter is keyed on the
 *     ACCOUNT and charges only on FAILURE (app/api/v1/auth/login/
 *     route.ts:156/172), so four correct logins never trip it — no
 *     `_resetRateLimits()` call is needed, and none is possible from
 *     a browser script: it is an in-process server function.
 *
 *   - SKELETON-AWARE WAITS. A fixed timeout captures the loading
 *     skeleton instead of the loaded page, and `networkidle` never
 *     settles on the polling pages (the feed, the dispatcher queue).
 *     Every route declares a `ready` selector that only exists once
 *     its content is on screen; the wait is that selector, plus a
 *     short paint buffer.
 *
 *   - A MINIMUM FILE SIZE. A blank page renders under 5 KB; a real
 *     page is 50 KB+. Any shot below the threshold is a FAILED
 *     capture and fails the run. This is the check that let a real
 *     defect (the dispatcher map rendering as `…`) hide behind a
 *     screenshot nobody looked at.
 *
 *   - EVERY ROUTE IN THE INVENTORY MUST APPEAR IN `INDEX.md`.
 *
 * ── Output ───────────────────────────────────────────────────────
 *
 *   screenshots/<section>/<NN>-<slug>-<viewport>[-<theme>].png
 *   screenshots/INDEX.md
 *
 * `screenshots/` is a DOCUMENTATION artefact. It is NOT the visual
 * regression gate — that is `tests-mockups/baselines/`, which is
 * regenerated on CI (ubuntu-latest) because Chromium rasterises the
 * Noto Sans Bengali font differently per platform. The two serve
 * different purposes and coexist. See tests-mockups/README.md.
 */

import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const BASE = process.env.CAPTURE_BASE ?? 'http://localhost:3000';
const OUT = process.env.CAPTURE_OUT ?? 'screenshots';

/**
 * A shot under this size is treated as a failed capture.
 *
 * A blank or near-blank page rasterises to a few KB. A real page with
 * text, cards and a map is tens of KB. The threshold is deliberately
 * low so it only fires on genuinely empty output.
 */
const MIN_BYTES = 5 * 1024;

const PASSWORD = '12345678';

/** The four personas, with the role each one owns. */
const PERSONAS = {
  citizen: { phone: '01711000000', home: '/home' },
  dispatcher: { phone: '01711000001', home: '/dispatcher' },
  crew: { phone: '01711000002', home: '/crew' },
  admin: { phone: '01711000003', home: '/admin/tickets' },
};

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
};

/**
 * The route inventory — `finalize.md` Appendix A, 38 routes.
 *
 * Each entry is `[slug, path, role, readySelector]`.
 *
 * `role: null` means the route is PUBLIC and is captured anonymously.
 * `readySelector` is the selector that only exists once the page's
 * real content has rendered. When it is null the script falls back to
 * the generic skeleton check plus a paint buffer.
 */
const ROUTES = [
  // ── Public / auth (5) ───────────────────────────────────────────
  ['landing', '/', null, 'a[href="/login"]'],
  ['splash', '/splash', null, 'h1, h2'],
  ['login', '/login', null, 'input[type="tel"]'],
  ['register', '/register', null, 'input[type="tel"]'],
  ['verify-otp', '/verify-otp', null, 'input, [data-testid="dev-otp-hint"]'],

  // ── Citizen (3) ─────────────────────────────────────────────────
  ['home', '/home', 'citizen', 'a.home-report-action'],
  ['feed', '/feed', 'citizen', 'h1'],
  ['profile', '/profile', 'citizen', 'h1'],

  // ── Citizen report flow (6) ─────────────────────────────────────
  ['report-location', '/report/location', 'citizen', '[data-report-step-page]'],
  ['report-photo', '/report/photo', 'citizen', '[data-report-step-page]'],
  ['report-category', '/report/category', 'citizen', '[data-report-step-page]'],
  ['report-note', '/report/note', 'citizen', '[data-report-step-page]'],
  ['report-summary', '/report/summary', 'citizen', '[data-report-step-page]'],
  ['report-submitted', '/report/ticket_seed_routed_1/submitted', 'citizen', '[data-testid="report-confirmation-code"]'],

  // ── Citizen reports (2) ─────────────────────────────────────────
  ['reports-list', '/reports', 'citizen', '[data-testid="reports-list"]'],
  ['reports-detail', '/reports/ticket_seed_routed_1', 'citizen', '[data-testid="report-detail-code"]'],

  // ── Dispatcher (6) ──────────────────────────────────────────────
  ['dispatcher-queue', '/dispatcher', 'dispatcher', '[data-testid="dispatcher-queue-page"]'],
  ['dispatcher-map', '/dispatcher/map', 'dispatcher', '[data-testid="dispatcher-dedup-link"], [data-testid="dispatcher-map-empty"]'],
  ['dispatcher-monitor', '/dispatcher/monitor', 'dispatcher', '[data-testid="dispatcher-monitor-activity"]'],
  ['dispatcher-dedup', '/dispatcher/dedup', 'dispatcher', '[data-testid="dispatcher-dedup-page"]'],
  ['dispatcher-performance', '/dispatcher/performance', 'dispatcher', '[data-testid="dispatcher-performance-charts"]'],
  ['dispatcher-ticket', '/dispatcher/tickets/ticket_seed_routed_1', 'dispatcher', '[data-testid="dispatcher-action-bar"]'],

  // ── Crew (5) ────────────────────────────────────────────────────
  ['crew-dashboard', '/crew', 'crew', '[data-testid="crew-dashboard-page"]'],
  ['crew-map', '/crew/map', 'crew', '[data-testid="crew-map-page"]'],
  ['crew-activity', '/crew/activity', 'crew', '[data-testid="crew-activity-page"]'],
  ['crew-safety-guide', '/crew/safety-guide', 'crew', 'h1'],
  ['crew-ticket', '/crew/tickets/ticket_seed_routed_1', 'crew', '[data-testid="crew-photo"]'],

  // ── Admin (10) ──────────────────────────────────────────────────
  ['admin-console', '/admin', 'admin', '[data-testid="admin-metric-strip"]'],
  ['admin-audit', '/admin/audit', 'admin', 'h1'],
  ['admin-cities', '/admin/cities', 'admin', 'h1'],
  ['admin-city-setup', '/admin/cities/city_dhaka_north/setup', 'admin', 'h1'],
  ['admin-city-taxonomy', '/admin/cities/city_dhaka_north/taxonomy', 'admin', 'h1'],
  ['admin-city-users', '/admin/cities/city_dhaka_north/users', 'admin', 'h1'],
  ['admin-city-wards', '/admin/cities/city_dhaka_north/wards', 'admin', 'h1'],
  ['admin-city-adoption', '/admin/cities/city_dhaka_north/adoption', 'admin', 'h1'],
  ['admin-tickets', '/admin/tickets', 'admin', 'h1'],
  ['admin-ticket-detail', '/admin/tickets/ticket_seed_routed_1', 'admin', '[data-testid="admin-tickets-meta"]'],

  // ── Dev-only (1) ────────────────────────────────────────────────
  ['dev-login', '/dev/login', null, 'h1, h2'],
];

/**
 * The surfaces that are also captured in DARK.
 *
 * Dark mode is a documented feature (the appearance boot script reads
 * `cityfix.preferred_appearance.v1`), so it is captured for the
 * surfaces a user spends real time on — not for all 38 routes, which
 * would triple the run for little added evidence.
 */
const DARK_SURFACES = new Set([
  'landing',
  'login',
  'home',
  'report-location',
  'report-summary',
  'dispatcher-queue',
  'dispatcher-map',
  'crew-dashboard',
  'crew-ticket',
  'admin-console',
  'admin-tickets',
]);

// ── The report flow's draft state ────────────────────────────────
//
// Steps 3–5 of the report flow (photo, category, note, summary) read
// their state from `sessionStorage`. Without a draft they redirect
// straight back to /report/location, so the capture would photograph
// the location step four times under four different names.
//
// The keys and the shape are the app's own — see the location step's
// write and `app/report/(create)/summary/page.tsx`.
const DRAFT_KEY = 'cityfix.reportDraft.v1';
const DEDUP_KEY = 'cityfix.reportDedup.v1';

const REPORT_DRAFT = {
  cityId: 'city_dhaka_north',
  wardId: 'ward_14',
  locationLat: 23.8042,
  locationLng: 90.4151,
  locationLabel: 'Mirpur, Dhaka',
  locationLabelBn: 'মিরপুর, ঢাকা',
  categoryId: 'cat_streetlight',
  photoUrls: [],
  note: 'রাস্তার আলো ৩ দিন ধরে বন্ধ আছে।',
  step: 'summary',
};

/**
 * The dedup context.
 *
 * The summary step is the dedup-DECLINE screen: it only renders when
 * a nearby duplicate was found and the citizen is choosing whether to
 * merge into it. With no dedup context the step redirects away, so
 * the context is seeded to make the screen reachable.
 */
const REPORT_DEDUP = {
  existingTicketId: 'ticket_seed_routed_1',
  distanceMeters: 12,
  existingStatus: 'routed',
};

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * Log in through the REAL login endpoint and return the page.
 *
 * The call is made from INSIDE the page so the `cityfix_session`
 * cookie is set on the browser context's own cookie jar, exactly as a
 * browser form post would.
 */
async function signIn(browser, phone, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await ctx.newPage();

  // Seed the report draft BEFORE the first navigation, so the report
  // steps find it. `addInitScript` runs on EVERY document, so a later
  // full navigation cannot lose it.
  await ctx.addInitScript(
    ([draftKey, draft, dedupKey, dedup]) => {
      try {
        window.sessionStorage.setItem(draftKey, JSON.stringify(draft));
        window.sessionStorage.setItem(dedupKey, JSON.stringify(dedup));
      } catch {
        /* sessionStorage can be unavailable; the route is then skipped */
      }
    },
    [DRAFT_KEY, REPORT_DRAFT, DEDUP_KEY, REPORT_DEDUP],
  );

  const result = await page.evaluate(
    async ([p, password]) => {
      const res = await fetch('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: p, password }),
      });
      return { status: res.status, body: await res.text() };
    },
    [phone, PASSWORD],
  ).catch(async () => {
    // `page.evaluate` needs a document; if the page has not navigated
    // yet, navigate to the base URL first and try again.
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 45000 });
    return page.evaluate(
      async ([p, password]) => {
        const res = await fetch('/api/v1/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: p, password }),
        });
        return { status: res.status, body: await res.text() };
      },
      [phone, PASSWORD],
    );
  });

  if (result.status !== 200) {
    throw new Error(
      `login for ${phone} failed: HTTP ${result.status} — ${result.body.slice(0, 200)}`,
    );
  }
  return { ctx, page };
}

// ---------------------------------------------------------------------------
// Waiting
// ---------------------------------------------------------------------------

/**
 * Wait until the page has actually rendered its content.
 *
 * The order matters:
 *
 *   1. The route's own `ready` selector, when it has one.
 *   2. The generic skeleton check — the report flow renders
 *      `ReportFlowSkeleton` (class `report-flow-skeleton`) while it
 *      loads, and several dashboards render a `*-kpi-skeleton`.
 *   3. The ELLIPSIS check. Several pages use a bare `…` character as
 *      their loading placeholder rather than a skeleton component —
 *      `app/crew/activity/page.tsx:184` and `app/admin/tickets/`
 *      (via `AdminTicketsTable`) both do. A page captured in that
 *      state is a 7 KB picture of a spinner, which is exactly the
 *      defect this sweep exists to catch, so the wait must not stop
 *      while one is on screen.
 *   4. A short paint buffer, so the browser has flushed the frame.
 *
 * `networkidle` is deliberately NOT used: the feed, the dispatcher
 * queue and the monitor all poll, so the network never goes idle and
 * the wait would time out on a perfectly healthy page.
 */
async function waitForReady(page, readySelector) {
  if (readySelector) {
    await page
      .locator(readySelector)
      .first()
      .waitFor({ state: 'visible', timeout: 30_000 })
      .catch(() => undefined);
  }

  // Generic skeleton check: wait for every skeleton to go away.
  await page
    .waitForFunction(
      () => {
        const skeletons = document.querySelectorAll(
          '.report-flow-skeleton, [data-testid$="-kpi-skeleton"], .skeleton',
        );
        for (const s of skeletons) {
          // A skeleton that is still in the DOM but hidden is fine.
          const style = window.getComputedStyle(s);
          if (style.display !== 'none' && style.visibility !== 'hidden') {
            return false;
          }
        }
        return true;
      },
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => undefined);

  // The ellipsis-placeholder check.
  //
  // A page whose ONLY content is a `…` is a loading page. The check
  // is scoped to the main content area and requires the ellipsis to
  // be the entire trimmed text of the element that holds it, so a
  // page that legitimately renders `…` inside a sentence is not
  // mistaken for a loading state.
  await page
    .waitForFunction(
      () => {
        const roots = document.querySelectorAll(
          'main, [data-testid$="-page"], .role-app-content, .crew-page, .admin-page',
        );
        for (const root of roots) {
          const text = (root.textContent ?? '').trim();
          if (text === '…' || text === 'Loading...' || text === 'লোড হচ্ছে...') {
            return false;
          }
        }
        return true;
      },
      undefined,
      { timeout: 30_000 },
    )
    .catch(() => undefined);

  // Paint buffer — two frames is enough for the compositor to flush.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(null))),
      ),
  );
  await page.waitForTimeout(400);
}

/**
 * Wait for a MapLibre canvas to finish its first paint.
 *
 * A map page renders its shell long before the map has drawn anything:
 * the canvas element exists, but the style, the ward mosaic and the
 * pins are added asynchronously after MapLibre's `load` event. A
 * screenshot taken then shows an empty grey rectangle that reads as a
 * broken map.
 *
 * The observable signal is the tile/style REQUESTS. MapLibre cannot
 * draw anything until it has fetched the style and the raster tiles,
 * so the first tile request is proof that the map has initialised and
 * is about to paint.
 *
 * ⚠️ In a sandbox with no external network egress the tile IMAGES
 * never arrive, so the basemap renders as grey placeholders while the
 * app's own layers (the ward mosaic, the pins) still draw. That is an
 * environment limitation, not a product defect — so the wait is on
 * the REQUEST, never on the pixels.
 *
 * ⚠️ The ward mosaic is a 0.18-opacity wash (lib/map/ward-layers.ts)
 * and the ward labels are MapLibre SYMBOL layers, not HTML markers.
 * With no basemap underneath, both are very hard to see in the
 * capture. That is expected on an offline machine; the map shot on a
 * networked one is the reference.
 */
async function waitForMapPaint(page) {
  // ── Step 1: wait for the canvas to APPEAR ─────────────────────────
  //
  // The first version of this function asked ONCE whether a canvas
  // existed and returned immediately if it did not. That was a
  // silent, wrong answer: the map component mounts asynchronously
  // (React hydration + a dynamic import of maplibre-gl), so on a
  // cold page the canvas does not exist YET when this runs. The
  // function returned in 7 ms, the capture took a screenshot of a
  // page whose map had not mounted, and the shot showed a blank
  // grey rectangle where the basemap should be.
  //
  // The diagnostic that found it:
  //
  //     DIAG dispatcher-map-desktop: tiles=0 canvases=0 waited=7ms
  //
  // `canvases=0` — there was never a map on the page at all. The
  // screenshot was not "a map that failed to paint"; it was "no
  // map".
  //
  // So the canvas is now WAITED FOR, and a page that genuinely has
  // no map is detected by the timeout.
  //
  // ⚠️ The timeout here is 6 s, NOT 20 s. Most of the 38 routes have
  // no map at all, and each of them pays this timeout in full — 30
  // pages × 20 s is ten minutes of a sweep doing nothing. The real
  // map pages mount their canvas within ~2 s of the ready signal
  // (the measured `waited=` figures for `dispatcher-map-*` and
  // `crew-map-*` were 2.5–4 s INCLUDING the tile wait), so 6 s is
  // generous headroom for a slow machine and still cheap.
  const canvasAppeared = await page
    .waitForFunction(
      () => {
        const canvas = document.querySelector('.maplibregl-canvas');
        if (!canvas) return false;
        const rect = canvas.getBoundingClientRect();
        return rect.width > 100 && rect.height > 100;
      },
      undefined,
      { timeout: 6_000 },
    )
    .then(() => true)
    .catch(() => false);

  // No map on this page → nothing to wait for. The timeout is the
  // signal, not a failure: most of the 38 routes have no map.
  if (!canvasAppeared) return { canvas: false, tiles: false };

  // ── Step 2: wait for the TILES to COMPLETE, not to start ─────────
  //
  // The signal that matters is the tile fetch finishing. MapLibre
  // cannot paint a basemap it has not downloaded.
  //
  // ⚠️ `performance.getEntriesByType('resource')` reports an entry as
  // soon as the request is issued, NOT when it completes — so the
  // first version of this check returned after 152 ms, long before
  // the tiles had arrived. The completion signal is the entry's
  // `responseEnd`, which the Resource Timing API only fills in once
  // the response has been received.
  //
  // ⚠️ `transferSize` is deliberately NOT tested. The OSM tile
  // server sends no `Timing-Allow-Origin` header, so a cross-origin
  // timing entry reports `transferSize: 0` even for a perfectly good
  // download — testing it would reject every real tile.
  //
  // ⚠️ In a sandbox with no external network egress no tile ever
  // arrives, so the wait TIMES OUT and the capture proceeds with the
  // grey placeholders. That is an environment limitation, not a
  // product defect — so the timeout is a floor, not a failure.
  const tileArrived = await page
    .waitForFunction(
      () => {
        const entries = performance.getEntriesByType('resource');
        return entries.some(
          (e) =>
            e.name.includes('tile.openstreetmap.org') &&
            e.responseEnd > 0 &&
            e.responseEnd >= e.requestStart,
        );
      },
      undefined,
      { timeout: 20_000 },
    )
    .then(() => true)
    .catch(() => false);

  if (tileArrived) {
    // The tiles are in the browser cache. MapLibre still needs a
    // beat to decode, upload and composite them — but that beat is
    // a compositor flush, not a network wait, so it is short and
    // genuinely fixed.
    await page.waitForTimeout(2500);
  } else {
    // No tile arrived (offline sandbox, or a map with no basemap).
    // Wait long enough for the app's own layers — the ward mosaic
    // and the pins — to draw, so the capture still shows the parts
    // the APP is responsible for.
    await page.waitForTimeout(3000);
  }

  return { canvas: true, tiles: tileArrived };
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

const index = [];

/**
 * Capture one route and record it in the index.
 *
 * Returns null on success and an error string on failure — the run
 * reports every failure rather than stopping at the first, so one
 * broken page does not hide the state of the other 37.
 */
async function captureRoute(browser, entry, viewportName, theme) {
  // `path` and `ready` are read by `captureInto`, which takes the
  // whole `entry` — so they are not needed here.
  const [slug, , role] = entry;
  const viewport = VIEWPORTS[viewportName];
  const label = `${slug}-${viewportName}${theme === 'dark' ? '-dark' : ''}`;

  let ctx = null;
  try {
    if (role) {
      const persona = PERSONAS[role];
      const signed = await signIn(browser, persona.phone, viewport);
      ctx = signed.ctx;
      const page = signed.page;
      await captureInto(page, entry, viewportName, theme, label);
      await ctx.close();
      ctx = null;
    } else {
      ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      const page = await ctx.newPage();
      await captureInto(page, entry, viewportName, theme, label);
      await ctx.close();
      ctx = null;
    }
    return null;
  } catch (err) {
    if (ctx) await ctx.close().catch(() => undefined);
    return `${label}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

async function captureInto(page, entry, viewportName, theme, label) {
  const [slug, path, role, ready] = entry;

  // The theme MUST be set explicitly, in BOTH directions.
  //
  // The appearance default is `dark` (lib/theme/appearance.ts:26 —
  // `APPEARANCE_DEFAULT = 'dark'`), so a capture that does not set
  // the preference renders DARK. A "light" capture that relied on the
  // default would be a byte-identical copy of the dark one — which is
  // exactly the failure this script must not have, because the whole
  // point of the sweep is to show both appearances.
  //
  // The key must be written BEFORE the app boots: the appearance boot
  // script (app/appearance-boot.tsx) is an inline IIFE that reads it
  // during the first paint, to avoid a flash of the wrong theme.
  await page.addInitScript((value) => {
    try {
      window.localStorage.setItem('cityfix.preferred_appearance.v1', value);
    } catch {
      /* localStorage can be unavailable; the default theme applies */
    }
  }, theme);

  await page.goto(BASE + path, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await waitForReady(page, ready);
  const map = await waitForMapPaint(page);

  const section = SECTION_OF[slug] ?? 'misc';
  const dir = join(OUT, section);
  mkdirSync(dir, { recursive: true });

  const file = join(dir, `${label}.png`);
  await page.screenshot({ path: file, fullPage: true });

  const bytes = statSync(file).size;
  const title = await page.title().catch(() => '');
  const h1 = await page
    .locator('h1, h2')
    .first()
    .textContent()
    .catch(() => null);

  index.push({
    slug,
    path,
    role: role ?? 'public',
    viewport: viewportName,
    theme,
    // The path is relative to `screenshots/`, because that is where
    // INDEX.md lives — a link is resolved from the document, not from
    // the repo root.
    file: file.replace(/\\/g, '/').replace(/^screenshots\//, ''),
    bytes,
    title: (title || '').trim(),
    heading: (h1 || '').trim().slice(0, 80),
  });

  const sizeKb = (bytes / 1024).toFixed(1);
  if (bytes < MIN_BYTES) {
    throw new Error(
      `shot is ${sizeKb} KB — under the ${MIN_BYTES / 1024} KB floor, so the page rendered blank`,
    );
  }

  // ── The map guard ─────────────────────────────────────────────────
  //
  // A page that MOUNTED a MapLibre canvas but fetched no tile has a
  // blank basemap, and a blank basemap still produces a PNG well
  // above the size floor — so the floor check above passes and the
  // defect is INVISIBLE.
  //
  // That is exactly how the dispatcher map shipped blank: the
  // diagnostic was `canvases=0` (the canvas had not mounted yet at
  // capture time), the shot was a grey rectangle, and nothing in the
  // sweep complained.
  //
  // So the map state is now part of the capture's PASS/FAIL. A
  // mounted canvas with no tiles is a failure.
  //
  // ⚠️ This is deliberately tolerant of a canvas with no tiles ONLY
  // when the canvas never mounted — an offline sandbox can have no
  // map at all, and 30 of the 38 routes have no map. But once the
  // canvas IS there, the basemap is the app's own responsibility: the
  // tiles are fetched from a public OSM endpoint, and a capture with
  // no basemap is not a useful artefact.
  if (map.canvas && !map.tiles) {
    throw new Error(
      'a MapLibre canvas mounted but NO basemap tile arrived — the shot would be a blank grey map',
    );
  }

  console.log(`  captured ${file}  (${sizeKb} KB)`);
}

/** Which `screenshots/` subfolder a slug belongs in. */
const SECTION_OF = {
  landing: 'public',
  splash: 'public',
  login: 'public',
  register: 'public',
  'verify-otp': 'public',
  'dev-login': 'public',
  home: 'citizen',
  feed: 'citizen',
  profile: 'citizen',
  'report-location': 'report-flow',
  'report-photo': 'report-flow',
  'report-category': 'report-flow',
  'report-note': 'report-flow',
  'report-summary': 'report-flow',
  'report-submitted': 'report-flow',
  'reports-list': 'citizen',
  'reports-detail': 'citizen',
  'dispatcher-queue': 'dispatcher',
  'dispatcher-map': 'dispatcher',
  'dispatcher-monitor': 'dispatcher',
  'dispatcher-dedup': 'dispatcher',
  'dispatcher-performance': 'dispatcher',
  'dispatcher-ticket': 'dispatcher',
  'crew-dashboard': 'crew',
  'crew-map': 'crew',
  'crew-activity': 'crew',
  'crew-safety-guide': 'crew',
  'crew-ticket': 'crew',
  'admin-console': 'admin',
  'admin-audit': 'admin',
  'admin-cities': 'admin',
  'admin-city-setup': 'admin',
  'admin-city-taxonomy': 'admin',
  'admin-city-users': 'admin',
  'admin-city-wards': 'admin',
  'admin-city-adoption': 'admin',
  'admin-tickets': 'admin',
  'admin-ticket-detail': 'admin',
};

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

const argv = process.argv.slice(2);
const onlyIdx = argv.indexOf('--only');
const only = onlyIdx >= 0 ? argv[onlyIdx + 1] : null;

const routes = only
  ? ROUTES.filter(([slug]) => slug.includes(only))
  : ROUTES;

if (routes.length === 0) {
  console.error(`--only ${only} matched no route`);
  process.exit(2);
}

mkdirSync(OUT, { recursive: true });

console.log(`Capturing ${routes.length} routes from ${BASE}`);
const browser = await chromium.launch();
const failures = [];

for (const viewportName of Object.keys(VIEWPORTS)) {
  console.log(`\n── ${viewportName} ──`);
  for (const entry of routes) {
    const [slug] = entry;
    const themes = DARK_SURFACES.has(slug) ? ['light', 'dark'] : ['light'];
    for (const theme of themes) {
      const err = await captureRoute(browser, entry, viewportName, theme);
      if (err) {
        failures.push(err);
        console.error(`  FAILED  ${err}`);
      }
    }
  }
}

await browser.close();

// ── The INDEX ─────────────────────────────────────────────────────
const lines = [
  '# CityFix — screenshot index',
  '',
  `Generated by \`scripts/capture-pages.mjs\` against \`${BASE}\`.`,
  '',
  'Every route in `finalize.md` Appendix A, captured under the role that owns it.',
  'This folder is DOCUMENTATION. The visual regression gate is',
  '`tests-mockups/baselines/`, which is regenerated on CI (ubuntu-latest)',
  'because Chromium rasterises the Noto Sans Bengali font differently per',
  'platform — a Windows-generated baseline drifts past the tolerance.',
  '',
  `**${index.length} shots** across **${routes.length} routes**.`,
  '',
  '| # | Route | Path | Role | Viewport | Theme | Size | File |',
  '|---|---|---|---|---|---|---|---|',
];

index.forEach((s, i) => {
  lines.push(
    `| ${i + 1} | ${s.slug} | \`${s.path}\` | ${s.role} | ${s.viewport} | ${s.theme} | ${(s.bytes / 1024).toFixed(0)} KB | [${s.file}](${s.file}) |`,
  );
});

lines.push('', '## Page headings', '', '| Route | Heading |', '|---|---|');
for (const s of index) {
  lines.push(`| ${s.slug} | ${s.heading.replace(/\|/g, '\\|') || '(no heading)'} |`);
}

writeFileSync(join(OUT, 'INDEX.md'), lines.join('\n') + '\n', 'utf8');

// ── Verify every route made it into the index ─────────────────────
const captured = new Set(index.map((s) => s.slug));
const missing = routes
  .map(([slug]) => slug)
  .filter((slug) => !captured.has(slug));

console.log(`\n${index.length} shots → ${OUT}/INDEX.md`);
if (missing.length) {
  console.error(`MISSING from the index: ${missing.join(', ')}`);
}
if (failures.length) {
  console.error(`\n${failures.length} capture(s) failed:`);
  for (const f of failures) console.error(`  - ${f}`);
}
if (failures.length || missing.length) process.exit(1);
console.log('all routes captured');
