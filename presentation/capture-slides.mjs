/**
 * Render the presentation deck to PNGs for visual verification, and assert
 * that every slide's content fits inside the 1280x720 frame.
 *
 * Run with:  node presentation/capture-slides.mjs
 * Output:     presentation/preview/slide-N.png
 *
 * A slide FAILS if any content element's bottom edge crosses the footer's
 * top edge (the footer reserves the bottom 44px) or if the body scrolls.
 */

import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'preview');
mkdirSync(OUT, { recursive: true });

const SLIDE_H = 720;
const FOOTER_RESERVE = 44; // footer sits at bottom:26px + ~18px line

const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1,
});

await page.goto(`file://${join(HERE, 'index.html').replace(/\\/g, '/')}`);
await page.waitForLoadState('networkidle');

const slides = await page.locator('.slide').all();
console.log(`found ${slides.length} slides\n`);

let failures = 0;

for (let i = 0; i < slides.length; i++) {
  const file = join(OUT, `slide-${i + 1}.png`);
  await slides[i].screenshot({ path: file });

  // Measure content overflow inside the slide's body region.
  const report = await slides[i].evaluate((reserve) => {
    const slide = document.querySelector('.slide');
    const sr = slide.getBoundingClientRect();
    const limit = sr.top + sr.height - reserve;
    const problems = [];

    // Scroll overflow on the slide itself.
    if (slide.scrollHeight > slide.clientHeight + 1) {
      problems.push(
        `slide scrolls: scrollHeight ${slide.scrollHeight} > clientHeight ${slide.clientHeight}`,
      );
    }

    // Any visible element crossing the footer reserve line.
    for (const el of slide.querySelectorAll(
      '.slide__body *, .slide__body',
    )) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.height === 0 && r.width === 0) continue;
      if (r.bottom > limit + 0.5) {
        const cls = el.className?.baseVal ?? el.className ?? el.tagName;
        problems.push(
          `overflow ${Math.round(r.bottom - limit)}px past content limit: ` +
            `<${el.tagName.toLowerCase()} class="${cls}">`,
        );
      }
    }

    return { problems: problems.slice(0, 6), count: problems.length };
  }, FOOTER_RESERVE);

  if (report.count > 0) {
    failures++;
    console.log(`slide-${i + 1}.png  FAIL (${report.count})`);
    for (const p of report.problems) console.log(`   - ${p}`);
  } else {
    console.log(`slide-${i + 1}.png  OK`);
  }
}

await browser.close();

if (failures > 0) {
  console.log(`\n${failures} slide(s) overflow the 720px frame.`);
  process.exit(1);
}
console.log('\nAll slides fit.');
