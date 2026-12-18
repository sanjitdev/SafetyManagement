# Speaker Notes — CityFix & My AI-DLC Journey

**Deck:** `presentation/index.html` · 5 slides · 16:9 (1280×720)
**Total runtime target:** ~12–14 minutes (slide 5 is optional — see below)

---

## Slide 1 — Starting Point (~2.5 min)

**Open with the framing, not the product.** The brief says the journey is the
primary output — so say so out loud in the first sentence.

> "The project is the output. The journey is the point of this talk."

**Who I am.** Say it plainly and briefly — the audience does not need a CV.
The relevant framing: backend and data background, comfortable in code, *new*
to a disciplined spec-driven multi-role process. That gap is why the course
was worth taking, and it sets up Slide 3 honestly.

**The problem I chose.** Lead with the human problem, not the architecture:
in Dhaka a broken streetlight gets reported by phone, Facebook, or an app
chat — and then disappears. Nobody can say who owns it or whether it was
fixed. CityFix: a Bangla-first, four-role platform where a citizen files a
report with a photo and a map pin, and the city can route, triage, assign
and resolve it, with the citizen able to see the trail.

**What I expected.** Read the four bullets, then land the turn:

> "Not the features — deciding what was true."

This is the thesis of the whole talk. Which city is this ward in? Which role
may open this ticket? Does the number in that test report mean what I think
it means? Each of those was a real question in this project, and each answer
changed the next piece of work.

**If asked about the stack:** Next.js 14 App Router, Prisma + Postgres,
TypeScript strict. One repo, four roles. Keep it to one sentence — it is
not the point of this presentation.

---

## Slide 2 — My AI-DLC Journey (~3 min)

**The numbers first, then the mechanism.**

9 intents · 56 stories · 37 bolts · 9 ADRs · 2,035 unit tests · 358 route
specs · 25 visual baselines.

**The phase rail.** Walk it left to right. The one to dwell on is
**Deployment (07)** — it is greyed out, and that is deliberate: hosting was
*deferred*, and the readiness checklist governs it. The process made an
honest "not yet" a first-class outcome instead of a rushed release.

**The gates (left card).** These are the four that actually changed my work:

1. **Story → bolt traceability.** Every bolt names its stories; every story
   names its intent and unit. Nothing could drift silently.
2. **Type-check as the build gate.** ADR-001 made `tsc --noEmit` a per-bolt
   gate. An i18n key typo fails the build — you find it at compile time, not
   in a screenshot.
3. **Dependency ordering.** Bolts declare `requires_bolts` / `enables_bolts`.
   The dispatcher console could not start until the citizen surfaces landed.
4. **Complexity scored before work began** — complexity, uncertainty,
   dependency count, testing scope, file estimate. This is what let me split
   big work into small bolts that each finish.

**The artifacts (right card).** Nine intents, each with requirements, units
and stories. 37 bolts, each with its own plan → implement → test stages and
a test report. A standards layer (coding standards, API conventions,
architecture, plus standing rules for org / team / project). A decision
register with 9 ADRs — each with *alternatives rejected*. And a nine-part
audit trail.

**Close on the black band — this is the most important line on the slide:**

> "AI was most valuable as a context carrier and a consistency checker, not
> as a code generator."

Then give the proof: it could hold the whole intent → bolt → story graph in
view and tell me *this endpoint contradicts that scope rule* or *this story
already exists* — in a way I could not hold in my head across 37 bolts.

**If asked "didn't AI just write the code?"** — Good question, answer it
honestly. It wrote a great deal of the code. But the value was in the
*checking*, and the parts it could not judge: whether Ward 14 was really
where the seed put the ticket, whether a passing test was testing anything.
That is the bridge into Slide 3.

---

## Slide 3 — Challenges & Discoveries (~3.5 min)

**Three cards — take them in order. Each is a "wanted vs happened."**

### Discovery 1 — Status was fiction

16 stories still marked `in-progress` in their frontmatter had **already
shipped**. The metadata said one thing; the code said another.

Found by a refinement pass that compared every story against the source
instead of trusting the status field.

> "Status metadata is a claim, not a fact. I now grade by code reality and
> let the metadata catch up."

This one usually lands hardest with engineers — everyone in the room has
trusted a Jira status at some point.

### Discovery 2 — The gate was the point

I expected the redesign to start with a mockup. Instead, **the first bolt of
the final intent was "make CI trustworthy"** — because CI had failed 18 of 18
runs since it landed. Every later wave would otherwise have shipped against
a gate that reported nothing.

The fix itself took five minutes. But without it, "green" meant *nothing*.

> "I learned to fix the gate before trusting it."

### Discovery 3 — The map was lying

The default seeded coordinate sat in a ward that was **not** Ward 14 — so
tickets existed but were invisible in every dispatcher list. The geometry was
always complete; the **ward rows** were not. An authorising boundary had
silently become a locality label.

> "Real data exposed what mock data had hidden."

**Then the comparison band — read the right column explicitly:**

Deciding "a ward is an authorisation boundary, not a label" *before* the
code cost one paragraph. Deciding it afterwards cost a migration, a re-seed
of all 54 wards, and three refreshed visual baselines.

**And the black band — the single biggest change:**

I stopped treating *tests* as the end of the work and started treating
*verification* as the end of the work. When a baseline failed, I did not
regenerate it — I did a clean-HEAD A/B to ask whether I had broken
something, or had simply **fixed** what the baseline had captured.

---

## Slide 4 — Outcome & Learning (~3 min)

**The metrics.** Read them as evidence the process produced something
verifiable — not as bragging rights.

9 intents / 37 bolts · 2,035 unit tests at 94% coverage · 358 route specs ·
38 pages and 65 API routes.

**The three learning cards.** These are the actual deliverable:

1. **I specify before I build.** The unit brief and acceptance criterion come
   first. Costs a paragraph up front, saves a migration later.
2. **I distrust metadata.** Status fields, counts and "done" are claims until
   checked against code or data. Six audits in this project carried wrong
   numbers — so now I parse the tree and sum it myself.
3. **I fix the gate first.** A failing test is not always a broken feature.
   Before I change code I ask: is the baseline stale? was the environment
   wrong? was the assertion ever meaningful?

**"What I can now do differently"** — the forward-looking payload:

- Run a large multi-role build without losing the thread; the
  intent/bolt/story graph is my map.
- Delegate a bolt end-to-end and still know what changed, because the bolt
  carries its own plan, walkthrough and test report.
- Bring AI into an **audit**, not just into writing — it found the missing
  ward rows and the vacuous assertions.
- Stop and reverse-engineer reality — seed data, real boundaries, real role
  scope — before I trust a screen.

**Closing line.** Land this, do not trail off:

> "I came in expecting AI to write the code faster. I left understanding that
> the value was in making the decisions explicit — and in never trusting a
> status, a count, or a passing test without checking it against reality.
> That is what the process gave me, and that is what I now do."

---

## Slide 5 — One report, end to end (~2 min)

**This is the "so what did the process actually produce?" slide.** Present it
as evidence, not as a feature demo — every box on it is a real route, a real
API call, and a real state transition.

**Walk the top rail first — the 5 locked citizen steps:**

Location → Photo → Category → Note → Summary.

Worth one sentence: this order was **fixed in the code to match the contract**.
Before Intent 009 the *navigation* went Location → Category → Photo while the
step rail, the UX specs, and the mockup all said Photo was step 2 and
Category step 3. The navigation was the outlier, and it was corrected to
match. That is a small, perfect example of the process forcing one source of
truth — the rail order is declared in exactly one table.

**Then the four swimlanes.** The story is left to right, and it is one
ticket moving through four roles:

- **Citizen** — pins the spot (the map pin resolves to the citizen's *ward*;
  an out-of-bounds pin is rejected with a snap-to-boundary CTA), then
  submits. `POST /api/tickets` → 201, ticket `submitted`, and the trail and
  audit rows are written.
- **System** — the dedup check (same coordinates within 50 m of an open
  ticket raises a *prompt*, never a silent merge — the citizen can decline
  and file as new) and the scope validation (ward and category must belong to
  the session's city, else `400`).
- **Dispatcher** — triages from a queue scoped to ward + department, sets
  priority, routes to the owning department, and assigns a crew in that ward.
- **Field crew** — starts work (`in_progress`, SLA clock running since
  routing), then resolves — and an **after-photo plus a note are required**
  to resolve. Resolving also releases the dedup key, so the same pothole can
  legitimately be reported again next month.

**Point at the status machine:** `submitted → routed → in_progress →
resolved`, with `cancelled` reachable from any open state. Every arrow is a
guarded transition — an invalid one returns `409`.

**Then the guarantees card — this is where the AI-DLC work shows up:**

1. Every transition writes **status + trail + audit in one transaction**. The
   citizen-facing trail can never describe a state the ticket never reached.
2. A **compare-and-swap guard** rejects a second writer, so two dispatchers
   cannot both move the same ticket.

Say why that matters: the trail *is* the product's trust surface. A ticket
that ended `cancelled` but carried a row claiming `in_progress` would make
the whole platform untrustworthy — so the fix went into the transition
engine, and the dev store was made to mirror it exactly, so CI could not
pass while production silently lost updates.

**Close on the black band:**

> "The citizen sees the same trail the dispatcher and crew act on. That is the
> trust surface — and it was built deliberately, not retrofitted."

**If the audience wants a demo here**, the shortest path is: open the citizen
view, file a report, then switch to the dispatcher role and move it through
`routed → in_progress`. The trail on the citizen side updates as you go.

---

## Appendix — if questions go deep

| Likely question | Short answer |
|---|---|
| "How is this different from just writing a spec?" | The spec is a *decision made early*, and every downstream artifact is linked to it. The refinement pass compares status to source — a spec alone can't catch that. |
| "Did the AI-DLC structure slow you down?" | It slowed me down at the start of each bolt and saved me at the end. The CI-unblock bolt and the ward-boundary decision are the evidence. |
| "What would you do differently now?" | Front-load the boundary and scope decisions into the intent, not the implementation. I wrote some of them too late. |
| "Is it production-ready?" | No — and the process says so honestly. The readiness checklist scored it 44% at one snapshot; the three Critical blockers are now closed, but hosting is deliberately deferred. |
| "What did AI get wrong?" | It wrote plausible code that satisfied the letter of a requirement while missing the intent — e.g. scope filters that let a list show an item the detail endpoint then refused. Those were product bugs, not typos. |

---

## Files

| Path | What it is |
|---|---|
| `presentation/index.html` | The deck — open in any browser |
| `presentation/styles.css` | Design tokens + layout (mirrors the product's own tokens) |
| `presentation/assets/*.png` | The four real role dashboards |
| `presentation/capture-slides.mjs` | Renders slides to PNG **and fails if any slide overflows 720px** |
| `presentation/preview/slide-N.png` | Rendered previews (also what you export from) |
| `presentation/SPEAKER-NOTES.md` | This file |

**To export to PDF:** open `index.html` in Chrome → Print → Save as PDF →
Paper size *Custom (1280×720)*, margins *None*, Background graphics *on*.
Or use the rendered PNGs in `preview/` directly.
