/**
 * The report step's SIDE PANEL must never cover the step's content.
 *
 * WHY THIS SPEC EXISTS
 * --------------------
 * Every report step page is a TWO-ROW grid: the content column and a
 * side panel (`ReportStepAside`). On a narrow viewport the grid
 * collapses to ONE COLUMN — the panel drops below the content — and
 * the region (`.role-app-content`) becomes the single scroll
 * container.
 *
 * That collapse was BROKEN, and it broke the citizen's ability to
 * finish a report.
 *
 * `app/globals.css` asked for the narrow-viewport layout with:
 *
 *     @media (max-width: 1180px) {
 *       .role-app-content > [data-report-step-page] { height: auto; ... }
 *     }
 *
 * but every step page sets `height: var(--report-content-height)`
 * INLINE, and an inline style beats a stylesheet rule that carries
 * no `!important`. So the grid stayed pinned to the region's height
 * while still being two rows: the two auto rows were SPLIT to fill
 * it (400px for the content, 257px for the panel on a 390×844
 * phone), while the content column actually needed 766px.
 *
 * The column's `overflow-y` is deliberately forced to `visible` on a
 * narrow viewport (one scrollbar, on the region), so the clipped
 * content PAINTED OVER — under the panel, which occupies row 2. The
 * summary step's confirmation checkbox sat at y=698, the panel
 * covered y=478..736, and the checkbox was simply unreachable:
 *
 *     locator.check: <aside lang="bn"> intercepts pointer events
 *
 * Scrolling did not help. The region could scroll 19px (766 vs 747)
 * and the checkbox moved by 19px — still under the panel.
 *
 * The fix adds `!important` to the narrow-viewport `height: auto`
 * and states the collapsed rows explicitly (`auto auto`), so the
 * grid sizes to its content and the panel sits BELOW the content.
 * `app/report/(create)/location/page.tsx` already did this for its
 * own grid.
 *
 * WHAT IT ASSERTS
 * ---------------
 * The INVARIANT, not the pixels:
 *
 * 1. On a phone viewport, no report step's content column is
 *    CLIPPED — its scroll height does not exceed its client height.
 *    This is the property the bug violated (766 vs 400).
 * 2. On a phone viewport, the side panel does not OVERLAP the
 *    content column — the panel's top edge is at or below the
 *    content's bottom edge. This is the property that made the
 *    checkbox unreachable.
 * 3. On a phone viewport, the summary's confirmation checkbox is
 *    actually TICKABLE — the user-visible consequence.
 * 4. On a DESKTOP viewport the two-region layout is unchanged: the
 *    panel is beside the content, not below it. The fix must not
 *    leak into the wide layout.
 */

import { test, expect, Page } from '@playwright/test';
import { waitForHydrated } from './helpers/hydration';

const BASE = process.env.BASE_URL ?? 'http://localhost:3000';

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };

/** The report steps that carry a side panel. */
const STEP_PAGES = [
  '/report/location',
  '/report/category',
  '/report/photo',
  '/report/note',
  '/report/summary',
];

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
 * Sign in as the citizen.
 *
 * The dev-persona endpoint (`/api/dev/login`) is for the STAFF
 * roles; a citizen signs in with a phone number and a password.
 *
 * The hydration wait is NOT optional. The login page is server
 * rendered, so the submit button is VISIBLE long before React has
 * attached its handler — and a click that lands in that window is
 * swallowed: the DOM event fires, React's synthetic handler never
 * runs, and the symptom looks exactly like a product bug. Playwright
 * reports it as "waiting for element to be visible, enabled and
 * stable", which is a misleading message for "the page never became
 * interactive".
 *
 * The probe target is the FORM, not the button. The submit button is
 * a plain `<button type="submit">` inside a `<form onSubmit={...}>`,
 * so the handler lives on the form — the button itself carries no
 * `onClick`/`onChange` prop, and waiting for THOSE on the button
 * waits forever.
 */
async function signInAsCitizen(page: Page) {
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded' });
  await page.locator('input[type="tel"]').waitFor({ state: 'visible', timeout: 20_000 });
  await waitForHydrated(page, 'form');
  await page.locator('input[type="tel"]').fill('+8801711000000');
  await page.locator('input[type="password"]').fill('12345678');
  await page.locator('button[type="submit"]').click();
  await page.waitForURL(/\/home/, { waitUntil: 'commit', timeout: 30_000 });
}

/**
 * Seed the dedup context the summary step needs.
 *
 * Without it, `app/report/(create)/summary/page.tsx` redirects to
 * `/report/location`, and the summary's confirmation checkbox is
 * never rendered at all.
 *
 * `addInitScript`, NOT `page.evaluate`. The summary's effect reads
 * the context ON MOUNT and redirects away if it is absent — so the
 * context has to be in `sessionStorage` BEFORE the first navigation,
 * not after it. Seeding after `goto()` was a race: the redirect had
 * usually already fired by the time the seed landed, and the
 * subsequent `reload()` then reloaded whatever URL the browser was
 * on. It passed in isolation and failed in the full suite, which is
 * the worst way for a race to show up.
 *
 * `addInitScript` runs before every document, so the context is
 * present on the first paint of every navigation.
 */
async function seedDedupContext(page: Page) {
  await page.addInitScript(() => {
    try {
      window.sessionStorage.setItem(
        'cityfix.reportDedup.v1',
        JSON.stringify({
          existingTicketId: 'ticket_seed_routed_1',
          distanceMeters: 42,
          existingStatus: 'routed',
        }),
      );
    } catch {}
  });
}

/**
 * The geometry of the step's content column and side panel.
 *
 * Returns `null` for a column that is not present on the page, so
 * the caller can assert per page rather than assume a shape.
 */
async function measureStep(page: Page) {
  return page.evaluate(() => {
    const step = document.querySelector('[data-report-step-page]');
    if (!step) return null;

    // The content column is the first ELEMENT child that is a
    // block-level container (the pages put a `<style>` element first,
    // which has no box).
    const kids = Array.from(step.children).filter(
      (el) => el.tagName !== 'STYLE' && el.tagName !== 'SCRIPT',
    );
    const content = kids.find((el) => el.tagName !== 'ASIDE') ?? null;
    const aside = kids.find((el) => el.tagName === 'ASIDE') ?? null;

    const box = (el: Element | null) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };

    const region = document.querySelector('.role-app-content');

    return {
      path: location.pathname,
      gridColumns: getComputedStyle(step).gridTemplateColumns,
      gridRows: getComputedStyle(step).gridTemplateRows,
      contentBox: box(content),
      contentScrollHeight: content?.scrollHeight ?? null,
      contentClientHeight: content?.clientHeight ?? null,
      contentOverflowY: content ? getComputedStyle(content).overflowY : null,
      asideBox: box(aside),
      regionScrollHeight: region?.scrollHeight ?? null,
      regionClientHeight: region?.clientHeight ?? null,
      // Is the checkbox hit-testable at its own centre? This is the
      // user-visible consequence, measured directly.
      checkboxHit: (() => {
        const cb = document.querySelector('input[type="checkbox"]');
        if (!cb) return null;
        const r = cb.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
        const hit = document.elementFromPoint(
          r.left + r.width / 2,
          r.top + r.height / 2,
        );
        return !!hit && (hit === cb || cb.contains(hit));
      })(),
    };
  });
}

/**
 * Wait until the report step has actually rendered its content.
 *
 * A fixed sleep is a timing assumption, and the layout is what this
 * spec measures — sampling mid-render measures the wrong box. The
 * step pages render a `ReportFlowSkeleton` until their fetches
 * settle, so the signal is "the step page exists AND the skeleton is
 * gone".
 *
 * The summary step additionally REDIRECTS to `/report/location` when
 * the dedup context is missing, so the wait tolerates either page.
 */
async function waitForStepReady(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const step = document.querySelector('[data-report-step-page]');
      if (!step) return false;
      if (document.querySelector('.report-flow-skeleton')) return false;
      return true;
    },
    undefined,
    { timeout: 20_000 },
  );
}

test.describe('the report step side panel never covers the step content', () => {
  test('on a phone viewport no step clips its content column', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await forceLightTheme(page);
    // Installed BEFORE the first navigation — see `seedDedupContext`.
    await seedDedupContext(page);
    await signInAsCitizen(page);

    for (const path of STEP_PAGES) {
      await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
      // The step renders a skeleton until its fetches settle.
      await waitForStepReady(page);

      const m = await measureStep(page);
      expect(m, `${path} did not render a report step page`).not.toBeNull();
      if (!m) continue;

      expect(
        m.contentScrollHeight,
        `${path}: the content column is clipped on a phone — its content is ` +
          `${m.contentScrollHeight}px tall but the column is only ` +
          `${m.contentClientHeight}px, so the overflow is painted under the side panel`,
      ).toBeLessThanOrEqual((m.contentClientHeight ?? 0) + 1);
    }
  });

  test('on a phone viewport the side panel sits below the content, never over it', async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    await forceLightTheme(page);
    await seedDedupContext(page);
    await signInAsCitizen(page);

    for (const path of STEP_PAGES) {
      await page.goto(BASE + path, { waitUntil: 'domcontentloaded' });
      await waitForStepReady(page);

      const m = await measureStep(page);
      expect(m, `${path} did not render a report step page`).not.toBeNull();
      if (!m?.contentBox || !m.asideBox) continue;

      // The panel must not overlap the content column's box. When the
      // grid has collapsed to one column, the panel's top edge is at
      // or below the content's bottom edge.
      expect(
        m.asideBox.top,
        `${path}: the side panel (top ${m.asideBox.top}) overlaps the content ` +
          `column (bottom ${m.contentBox.bottom}) — it paints over the step`,
      ).toBeGreaterThanOrEqual(m.contentBox.bottom - 1);
    }
  });

  test('the summary confirmation checkbox is tickable on a phone', async ({ page }) => {
    await page.setViewportSize(PHONE);
    await forceLightTheme(page);
    await seedDedupContext(page);
    await signInAsCitizen(page);

    await page.goto(BASE + '/report/summary', { waitUntil: 'domcontentloaded' });

    const checkbox = page.locator('input[type="checkbox"]').first();
    await expect(checkbox, 'the summary step must render a confirmation checkbox').toBeAttached(
      { timeout: 20_000 },
    );

    // The direct consequence. Before the fix this timed out with
    // "<aside lang="bn"> intercepts pointer events".
    await checkbox.check({ timeout: 15_000 });
    await expect(checkbox).toBeChecked();
  });

  test('on a desktop viewport the side panel stays beside the content', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await forceLightTheme(page);
    await seedDedupContext(page);
    await signInAsCitizen(page);

    await page.goto(BASE + '/report/summary', { waitUntil: 'domcontentloaded' });
    await waitForStepReady(page);

    const m = await measureStep(page);
    expect(m, '/report/summary did not render a report step page').not.toBeNull();
    if (!m?.contentBox || !m.asideBox) return;

    // Beside, not below: the panel starts to the RIGHT of the
    // content. The narrow-viewport fix must not leak into the wide
    // layout.
    expect(
      m.asideBox.left,
      'on a desktop viewport the side panel must sit beside the content column',
    ).toBeGreaterThanOrEqual(m.contentBox.right - 1);
  });
});
