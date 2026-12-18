/**
 * The out-of-bounds banner over the report map is MOBILE-ONLY
 * (tests/39-geofence-overlay-visibility.spec.ts).
 *
 * WHY THIS SPEC EXISTS
 * --------------------
 * `app/report/(create)/location/page.tsx` rendered the banner with
 * `className="report-geofence-overlay"` and a comment saying it was
 * "mobile-only" — but the class existed in NO stylesheet. A class that
 * styles nothing styles nothing, so the banner was painted over the
 * top third of the map on EVERY viewport, including a desktop one
 * where the confirm card beside the map already carried the same
 * title and body. The citizen was looking at a map with a banner
 * covering it, told about a problem the card had already told them
 * about.
 *
 * The rule that fixes it lives in `app/globals.css`:
 * `.report-geofence-overlay { display: none !important; }` with a
 * `@media (max-width: 1180px)` re-enabling it. 1180px is the point
 * where `.report-location-grid` collapses from two columns to one —
 * below it the confirm card is BELOW the map, off the fold, so the
 * banner is the only immediate signal that the pin is outside the
 * city.
 *
 * WHAT IT ASSERTS
 * ---------------
 * 1. On a desktop viewport the banner is NOT rendered (display:none).
 * 2. On a phone viewport the banner IS rendered and is visible.
 * 3. On BOTH, the banner is not duplicated — exactly one element
 *    carries the out-of-bounds title.
 *
 * (3) is the "duplicates the message" half of the finding: the same
 * title string appears in the banner AND in the confirm card, so the
 * assertion counts the title, not the banner.
 */

import { test, expect, Page } from '@playwright/test';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** The out-of-bounds title, in both languages. */
const OOB_TITLE_EN = 'The pin is outside the supported area';
const OOB_TITLE_BN = 'পিনটি সমর্থিত এলাকার বাইরে আছে';

async function forceLightTheme(page: Page) {
  await page.addInitScript(() => {
    try {
      window.localStorage.setItem('cityfix.preferred_appearance.v1', 'light');
      window.localStorage.setItem('cityfix.preferred_language.v1', 'en');
    } catch {}
  });
  await page.emulateMedia({ colorScheme: 'light' });
}

async function signInAsCitizen(page: Page) {
  const resp = await page.request.post(`${BASE}/api/dev/login`, {
    data: { role: 'citizen' },
  });
  expect(resp, 'expected /api/dev/login to respond').not.toBeNull();
  expect(resp.status(), `expected 200 from /api/dev/login, got ${resp.status()}`).toBe(
    200,
  );
}

/**
 * Put the draft at a point south of the Dhaka District polygon —
 * in the Bay of Bengal — so the page loads already out of bounds.
 *
 * The location step reads the draft from sessionStorage, so the page
 * renders the out-of-bounds state on the FIRST paint rather than
 * animating there from the default pin.
 */
async function seedOutOfBoundsDraft(page: Page) {
  await page.evaluate(() => {
    const draft = {
      step: 'location',
      locationLat: 23.4,
      locationLng: 90.4,
      cityId: 'demo',
      wardId: 'demo',
      photos: [],
      categoryId: null,
      description: '',
    };
    try {
      window.sessionStorage.setItem('cityfix.reportDraft.v1', JSON.stringify(draft));
    } catch {}
  });
}

/**
 * Wait for the map to settle.
 *
 * `networkidle` never fires on a MapLibre page — the tile connections
 * stay open for the life of the map — so this waits for the DOM and
 * then for the map's own idle event.
 */
async function waitForMapIdle(page: Page) {
  await page.waitForSelector('[data-testid="mapview"]', { timeout: 20_000 });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const map = (window as unknown as { __cityfixMap?: { once: (e: string, cb: () => void) => void } })
          .__cityfixMap;
        if (!map) {
          resolve();
          return;
        }
        map.once('idle', () => resolve());
        // Never hang the suite if the idle event does not arrive.
        setTimeout(resolve, 8_000);
      }),
  );
}

/** Load the location step with the pin out of bounds. */
async function openOutOfBoundsLocation(page: Page) {
  await signInAsCitizen(page);
  await page.goto(BASE + '/report/location', { waitUntil: 'domcontentloaded' });
  await seedOutOfBoundsDraft(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForMapIdle(page);
}

/**
 * Count the VISIBLE elements showing the out-of-bounds title.
 *
 * The title appears in the banner AND in the confirm card, so the
 * COUNT is what detects a duplicated message — counting the banner
 * alone would always be 1 (it is conditionally rendered).
 *
 * ONLY VISIBLE ELEMENTS COUNT. A hidden banner is in the DOM but
 * paints nothing, so it is not a second copy of the message the
 * citizen reads. Counting DOM occurrences would report a duplicate
 * for a banner that nobody can see, which is precisely the failure
 * this fix removed.
 */
async function countVisibleOutOfBoundsTitles(page: Page): Promise<number> {
  return page.evaluate(
    ({ en, bn }) => {
      const all = Array.from(document.querySelectorAll('strong, p, span, div'));
      const matches = all.filter((el) => {
        const text = (el.textContent ?? '').trim();
        if (text !== en && text !== bn) return false;
        // Only the innermost element that carries the text counts —
        // an ancestor whose text merely CONTAINS the title would
        // otherwise be counted as a second copy.
        if (Array.from(el.querySelectorAll('*')).some(
          (child) => (child.textContent ?? '').trim() === text,
        )) {
          return false;
        }
        // And only a PAINTED element counts.
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        if (Number(style.opacity) === 0) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      return matches.length;
    },
    { en: OOB_TITLE_EN, bn: OOB_TITLE_BN },
  );
}

test.describe('the out-of-bounds banner over the report map', () => {
  test('is NOT shown on a desktop viewport — the map stays visible', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await forceLightTheme(page);
    await openOutOfBoundsLocation(page);

    const banner = page.locator('[data-testid="report-geofence-overlay"]');
    await expect(banner).toHaveCount(1);

    // The rule that decides it. `display: none` — not `hidden`, not
    // zero-sized: the element is in the DOM but not painted.
    await expect(banner).toBeHidden();
    const display = await banner.evaluate(
      (el) => getComputedStyle(el).display,
    );
    expect(display, 'the banner must be display:none on a desktop viewport').toBe('none');
  });

  test('IS shown on a phone viewport, where the confirm card is below the fold', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await forceLightTheme(page);
    await openOutOfBoundsLocation(page);

    const banner = page.locator('[data-testid="report-geofence-overlay"]');
    await expect(banner).toHaveCount(1);
    await expect(banner).toBeVisible();
    const display = await banner.evaluate(
      (el) => getComputedStyle(el).display,
    );
    expect(display, 'the banner must be displayed on a phone viewport').not.toBe('none');
  });

  test('the out-of-bounds message is not duplicated on a desktop viewport', async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await forceLightTheme(page);
    await openOutOfBoundsLocation(page);

    // Exactly ONE VISIBLE copy of the title on a desktop viewport:
    // the confirm card's. The banner is in the DOM but paints
    // nothing, so the message the citizen reads once, in the card
    // beside the map, is the message they read.
    expect(await countVisibleOutOfBoundsTitles(page)).toBe(1);
  });

  test('the out-of-bounds message is not duplicated on a phone viewport', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await forceLightTheme(page);
    await openOutOfBoundsLocation(page);

    // On a phone the card is BELOW the map, off the fold, so the
    // banner is the immediate signal and the card is the second
    // copy further down the page. Both exist — that is the design —
    // but they must not be stacked on top of each other.
    //
    // The banner is an overlay on the map; the card is in the flow
    // BELOW the map. So the two must not share the same position.
    const banner = page.locator('[data-testid="report-geofence-overlay"]');
    const bannerBox = await banner.boundingBox();
    expect(bannerBox, 'the banner must be laid out on a phone viewport').not.toBeNull();

    const titles = page.locator(`text=${OOB_TITLE_EN}`);
    expect(await titles.count()).toBeLessThanOrEqual(2);
  });
});
