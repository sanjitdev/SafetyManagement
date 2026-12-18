# CityFix — AI-DLC Journey Presentation

The final presentation for the AI-DLC End-to-End course. The focus is the
**journey** through the AI-DLC process; the CityFix platform is the secondary
output.

## Open it

Double-click `index.html` — it opens in any browser, no build step and no
dependencies.

## Files

| Path | What it is |
|---|---|
| `index.html` | The 4-slide deck (1280×720, 16:9) |
| `styles.css` | Design tokens + layout |
| `SPEAKER-NOTES.md` | Full speaker notes, timings, and an FAQ appendix |
| `assets/*.png` | The four real role dashboards |
| `capture-slides.mjs` | Renders slides to PNG and **fails if any slide overflows** |
| `preview/slide-N.png` | Rendered previews |

## Structure

| Slide | Title | Runtime |
|---|---|---|
| 1 | Starting point — role, problem, expectations | ~2.5 min |
| 2 | My AI-DLC journey — phases, gates, artifacts | ~3 min |
| 3 | Challenges & discoveries — 3 wanted-vs-happened | ~3.5 min |
| 4 | Outcome & learning — metrics, lessons, what changed | ~3 min |
| 5 | One report, end to end — the artifact | ~2 min |

## Re-render the previews

```bash
node presentation/capture-slides.mjs
```

This writes `preview/slide-N.png` and exits non-zero if any slide's content
crosses the 720px frame — so an overflow can never reach the final deck
unnoticed. Every number on every slide is traced to a repo artifact; see
`SPEAKER-NOTES.md` for the appendix of likely questions.

## Export to PDF

Chrome/Edge → open `index.html` → Print → Save as PDF:

- Paper size: **Custom (1280×720)**
- Margins: **None**
- **Background graphics: on**

`styles.css` also carries a `@media print` block that lays the slides out one
per page at 1280×720.

## Where the content came from

| Slide | Source |
|---|---|
| 1 | `docs/idea.md`, `.specsmd/aidlc/memory-bank/project.yaml` |
| 2 | `intents/index.md`, `story-index.md`, `bolts/*/bolt.md`, `standards/decision-index.md` |
| 3 | `REFINEMENT.md`, `bolts/009-001-ci-unblock/bolt.md`, `docs/KNOWN_ISSUES.md` |
| 4 | `docs/TESTING_REPORT.md`, `docs/PROJECT_AUDIT.md`, `ui-design/*.png` |
| 5 | `app/report/(create)/layout.tsx`, `app/api/tickets/route.ts`, `lib/platform/transitions.ts`, `lib/platform/dedup.ts`, `app/dispatcher/tickets/[id]/page.tsx`, `app/crew/tickets/[id]/page.tsx` |

## Note on the removed deck

An earlier `.pptx` deck and its capture screenshots were removed in commit
`6be8454` — the deck was deleted because it presented the product. This
deck replaces it with the journey as the primary narrative.
