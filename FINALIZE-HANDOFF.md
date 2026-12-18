<!-- handed-off at 2026-11-19T06:05:44.925Z by finalize-handoff-watchdog.mjs -->
# Handoff — pick up the CityFix finalization plan

**From:** the other Puku CLI session (the one auditing and planning)
**To:** the `ancient-jumping-bear` session (PID 18444, session id `ac94ec42-ac14-4820-a1c3-6d2b294cb529`)
**Handed off at:** 2026-11-19T06:05:44.925Z

---

## The instruction

The user asked that, once the ward-aware-report-location work finishes, this
session starts the finalization work **using subagent-driven development**.

> "when the other puku session finishes work, tell it to start working on the
> finalize.md work with subagent driven development, do not commit or push
> anything without user verification"

Puku CLI has no cross-session messaging for standalone local sessions (the
`teams/<team>/inboxes/` mailbox is only polled by sessions running in a
team), so the instruction is delivered two ways:

1. **This file**, in the repo — visible in `git status` and in the working
   tree on your next turn.
2. **Task #22** in your own task queue
   (`~/.puku-cli/tasks/ac94ec42-ac14-4820-a1c3-6d2b294cb529/22.json`). The CLI
   injects a `task_reminder` into your prompt every 10 turns, listing your
   queue's tasks as `#<id>. [status] <subject>`.

## What to do

Read **`finalize.md`** at the repo root — 64 KB, 8 phases, each of the user's
six requests expanded into concrete, verifiable changes.

Work it **top to bottom, using subagent-driven development**: decompose each
phase into small tasks, dispatch a subagent per task, and verify each
subagent's output before accepting it.

Suggested order (severity-first — `finalize.md` §0 explains why):

| # | Section | Why now |
|---|---|---|
| 1 | §6 Bugs (BUG-1..BUG-9) | BUG-1 (the login rate limiter) is a live production bug; BUG-8 (`SessionProvider` false logout) makes the app look broken |
| 2 | §5 Breaking code | Fixes the 2 red unit tests and the CI baseline drift |
| 3 | §2 Citizen-to-citizen E2E | The headline user requirement |
| 4 | §1 Screenshots | Folders + baseline regeneration |
| 5 | §4 Backend richness | The largest phase; start once the above are green |
| 6 | §3 UI | **Proposal only — the user approves this plan before you implement it** |

## Constraints the user set

- **Do NOT commit. Do NOT push. Nothing goes to the remote without the user's
  explicit verification.** Leave the working tree dirty; the user stages and
  commits.
- §3 (UI) is a **proposal**. The user said "tell me what you are going to do,
  I will finalize the plan". Do not implement any UI change before approval.
- Visual baselines are regenerated **on CI only** (ubuntu-latest) — never by
  hand on Windows. See `finalize.md` §7 and the `regenerate-baselines.yml`
  workflow.
- The environment contract in `finalize.md` §7 (`CITYFIX_SEED_NOW`,
  `DEV_SKIP_WEBAUTHN`, real mode = the local Postgres) applies to any local
  test run you do.

## Two findings to start from

Both are already measured — do not re-derive them:

1. **`lib/platform/rate-limit.ts` locks out the 5th login from one IP.**
   Burst capacity is 4 in dev, **1 in production**. Measured: logins 1–4 →
   `200`, logins 5 and 6 → `429 rate_limited`. This is the root cause of the
   "citizen sees resolved" and "citizen rates the resolution" gaps in
   `tests/28-role-walkthrough.spec.ts`, and it locks out real users behind a
   shared NAT.
2. **Two unit tests are red** in `tests/unit/ward-aware-location-regression.test.ts`
   — they read `components/MapView.tsx` for the ward layer ids, but those
   constants moved to `lib/map/ward-layers.ts`. The refactor is correct; the
   assertions are stale.
