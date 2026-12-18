#!/usr/bin/env node
/**
 * finalize-handoff-watchdog (scripts/finalize-handoff-watchdog.mjs).
 *
 * WHAT IT DOES
 * -------------
 * Runs on a timer (every 5 minutes, via a Windows Scheduled Task) and checks
 * whether the OTHER Puku CLI session — the "ancient-jumping-bear" one, PID
 * 18444, session id `ac94ec42-ac14-4820-a1c3-6d2b294cb529` — has finished
 * its current work. When it has, this script hands it the rest of the task:
 * the `finalize.md` finalization plan, to be done with subagent-driven
 * development.
 *
 * WHY A SCRIPT AND NOT A MESSAGE
 * ------------------------------
 * Puku CLI has NO cross-session messaging for standalone local sessions.
 * The `teams/<team>/inboxes/<agent>.json` mailbox exists, but the poller
 * that reads it is gated on the session having a TEAM context
 * (`nut(state)` returns undefined without one), so a standalone session
 * never polls its inbox. There is no "send to session" command either —
 * the only slash commands are `session` (shows a remote session URL + QR),
 * `tasks`, `permissions`, `branch`, `plugin` and `exit`.
 *
 * So the delivery is done through the two channels that DO work:
 *
 *   1. A task file in the other session's OWN task queue
 *      (`~/.puku-cli/tasks/<sessionId>/<n>.json`). The CLI injects a
 *      `task_reminder` attachment into the prompt every 10 turns, listing
 *      that queue's tasks as `#<id>. [status] <subject>`. The other session
 *      will therefore SEE the handoff without anyone typing it.
 *
 *   2. A marker file in the repo, which shows up in `git status` and in
 *      the working tree on the session's next turn.
 *
 * WHAT COUNTS AS "THE OTHER SESSION IS DONE"
 * -------------------------------------------
 * Two independent signals, both required — so a session that is merely
 * quiet for a moment is not mistaken for a finished one:
 *
 *   A. TASK SIGNAL: every task in the other session's queue that existed
 *      BEFORE this watchdog was installed is `completed`. (Task 22, the
 *      handoff task, is deliberately excluded — it stays `pending`.)
 *
 *   B. IDLE SIGNAL: the other session's transcript has not grown for
 *      `IDLE_MINUTES` minutes. A session that is mid-turn — running
 *      Playwright, waiting on a CI run — is NOT done, no matter what its
 *      task list says.
 *
 * Once both signals fire, the script:
 *   - writes the handoff task as `pending` (so it is visibly actionable),
 *   - rewrites the repo marker file with a timestamp,
 *   - and STOPS itself (unregisters the scheduled task) so it does not
 *     keep nudging. A one-shot handoff, not a repeating nudge.
 *
 * IT ALSO RECOVERS IF THE OTHER SESSION DIES
 * ------------------------------------------
 * If the other session's process is gone AND its queue shows its work
 * finished, the script still delivers — a dead session cannot read its own
 * inbox, so the handoff is recorded for the next session to pick up via
 * the repo marker file.
 *
 * NEVER COMMITS, NEVER PUSHES
 * ---------------------------
 * The user's standing rule: nothing goes to the remote without their
 * explicit verification. This script only writes task files and a markdown
 * marker. It never runs git.
 *
 * USAGE
 * -----
 *   node scripts/finalize-handoff-watchdog.mjs            # check once
 *   node scripts/finalize-handoff-watchdog.mjs --status   # report, no side effects
 *   node scripts/finalize-handoff-watchdog.mjs --install  # register the scheduled task
 *   node scripts/finalize-handoff-watchdog.mjs --uninstall
 */

import { readFileSync, writeFileSync, _readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { execFileSync } from 'node:child_process';

const PUKU_HOME = join(homedir(), '.puku-cli');
const PROJECT_DIR = 'C--ZDrive-Folders-E2E-Training-SafetyManagement';
const TRANSCRIPT_DIR = join(PUKU_HOME, 'projects', PROJECT_DIR);

/** The session that must receive the handoff. */
const TARGET_SESSION_ID = 'ac94ec42-ac14-4820-a1c3-6d2b294cb529';
/** The session's OS process id (the CLI writes `<pid>.json` into sessions/). */
const TARGET_PID = 18444;

/** The task id this watchdog owns. */
const HANDOFF_TASK_ID = '22';

/** Minutes of transcript silence that mean "the session has stopped working". */
const IDLE_MINUTES = 12;

/** How many minutes to wait after both signals fire before delivering. */
const _CONFIRM_DELAY_MINUTES = 1;

/** The Windows scheduled task name. */
const SCHEDULED_TASK_NAME = 'CityFix-FinalizeHandoffWatchdog';

/**
 * WATCH MODE — keep the job armed after the handoff is delivered.
 *
 * The user asked for "a job that checks every 5 minutes". The default mode
 * is a ONE-SHOT: once the handoff is delivered the watchdog removes its own
 * scheduled task, because a repeating nudge would pile reminders onto a
 * session that is already working through the plan.
 *
 * WATCH MODE is different. The job stays registered and keeps ticking, but
 * it does NOT re-deliver on every tick — it only re-delivers if the delivery
 * has been LOST (the handoff task removed from the target's queue, or the
 * marker file deleted). That makes it a genuine safety net for a long-lived
 * session instead of a repeated nudge.
 *
 * Enabled with `--watch` on the command line.
 */
const WATCH_MODE = process.argv.includes('--watch');

/** Where the repo marker file goes. */
const MARKER_PATH =
  process.env.WATCHDOG_MARKER_PATH ??
  'C:/ZDrive Folders/E2E_Training/SafetyManagement/FINALIZE-HANDOFF.md';

/** Where the watchdog's own log goes. */
const LOG_PATH =
  process.env.WATCHDOG_LOG_PATH ?? join(PUKU_HOME, 'finalize-handoff-watchdog.log');

/**
 * The paths the watchdog reads and writes.
 *
 * Each is overridable by an environment variable so the TESTS can run the
 * real script against a scratch copy instead of mutating the live task
 * queue. An earlier version of the test edited the real task files in
 * place and then restored them — and a failure mid-way left task #20
 * wrongly marked `completed`, corrupting the live state. Running against a
 * copy makes that class of accident impossible.
 */
const TASK_DIR =
  process.env.WATCHDOG_TASK_DIR ?? join(PUKU_HOME, 'tasks', TARGET_SESSION_ID);
const TARGET_TRANSCRIPT =
  process.env.WATCHDOG_TRANSCRIPT ?? join(TRANSCRIPT_DIR, `${TARGET_SESSION_ID}.jsonl`);

/**
 * The tasks that existed in the other session's queue before the watchdog
 * was installed. Those are ITS work; the handoff task (22) is ours.
 *
 * Task 18 was "Add ward layers to staff dashboards", 19 "Verify staff ward
 * layers end to end", 20 "Regenerate staff-map visual baselines on CI",
 * 21 "Update memory for the ward-layer cycle". All four are the
 * ward-aware-report-location cycle the user referred to as "the other
 * session's work".
 */
const PRE_HANDOFF_TASK_IDS = ['18', '19', '20', '21'];

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    // appendFileSync would need an import; keep it simple with write+read
    let existing = '';
    try {
      existing = readFileSync(LOG_PATH, 'utf8');
    } catch {}
    writeFileSync(LOG_PATH, (existing + line + '\n').slice(-64 * 1024), 'utf8');
  } catch {}
  console.log(line);
}

function readTask(id) {
  try {
    const raw = readFileSync(join(TASK_DIR, `${id}.json`), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The transcript's last entry timestamp, in ms.
 * Returns null when the transcript is missing or unreadable.
 */
function lastTranscriptActivity() {
  try {
    const raw = readFileSync(TARGET_TRANSCRIPT, 'utf8');
    const lines = raw.split('\n').filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const o = JSON.parse(lines[i]);
        if (o.timestamp) return Date.parse(o.timestamp);
      } catch {}
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Is the other session's process still alive?
 *
 * `process.kill(pid, 0)` throws ESRCH when the process is gone and EPERM
 * when it exists but belongs to another user (still alive).
 */
function isTargetProcessAlive() {
  try {
    process.kill(TARGET_PID, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

/**
 * SIGNAL A — is the other session's own work finished?
 * Every pre-handoff task must be `completed`.
 */
function tasksFinished() {
  const ids = PRE_HANDOFF_TASK_IDS.filter((id) => existsSync(join(TASK_DIR, `${id}.json`)));
  if (ids.length === 0) return { ok: false, reason: 'no pre-handoff task files found' };
  const states = ids.map((id) => ({ id, status: readTask(id)?.status ?? 'missing' }));
  const outstanding = states.filter((s) => s.status !== 'completed');
  return {
    ok: outstanding.length === 0,
    states,
    outstanding,
    reason:
      outstanding.length === 0
        ? 'all pre-handoff tasks completed'
        : `outstanding: ${outstanding.map((s) => `#${s.id}=${s.status}`).join(', ')}`,
  };
}

/**
 * SIGNAL B — has the other session stopped working?
 */
function sessionIdle() {
  const last = lastTranscriptActivity();
  if (last === null) return { ok: false, reason: 'transcript unreadable' };
  const idleMs = Date.now() - last;
  return {
    ok: idleMs >= IDLE_MINUTES * 60_000,
    idleMinutes: Math.round(idleMs / 60_000),
    lastActivity: new Date(last).toISOString(),
    reason: `idle ${Math.round(idleMs / 60_000)} min (threshold ${IDLE_MINUTES})`,
  };
}

/**
 * The handoff task, as it should exist in the target's queue.
 *
 * Kept here so the watchdog can RE-CREATE the task file if it is deleted —
 * the watch-mode safety net needs to be able to rebuild the whole delivery,
 * not just refresh what is already there.
 */
const HANDOFF_TASK = {
  id: HANDOFF_TASK_ID,
  subject: 'Start the finalize.md work (user-assigned handoff)',
  description:
    'The user has asked that, once the ward-aware-report-location work finishes, this session picks up the CityFix finalization plan. Read C:\\ZDrive Folders\\E2E_Training\\SafetyManagement\\finalize.md (64 KB, 8 phases) and work it top to bottom using SUBAGENT-DRIVEN DEVELOPMENT: decompose each phase into small tasks, dispatch a subagent per task, and verify each subagent\'s output before accepting it. Start with the highest-severity items in section 6 (BUG-1..BUG-9), then section 5 (breaking code), then section 2 (the citizen-to-citizen E2E), section 1 (screenshots), section 4 (backend richness), and only then section 3 (UI) - and section 3 is a PROPOSAL the user must approve before any UI change is implemented. CRITICAL CONSTRAINT FROM THE USER: do NOT commit and do NOT push anything without user verification. Leave the working tree dirty and let the user stage and commit. The plan file also records the standing environment contract (CITYFIX_SEED_NOW, DEV_SKIP_WEBAUTHN, real mode = local Postgres) and the CI-only rule for visual baselines.',
  activeForm: 'Starting the finalize.md work',
  status: 'pending',
  blocks: [],
  blockedBy: [],
};

/** Write the handoff task as `pending` so it is visibly actionable. */
function deliverViaTaskQueue() {
  const path = join(TASK_DIR, `${HANDOFF_TASK_ID}.json`);
  const current = readTask(HANDOFF_TASK_ID);
  // A missing task file is recoverable: the whole task is defined above, so
  // it can be written from scratch. (The CLI's task loader deletes files
  // that fail schema validation, so a re-created file must be well-formed.)
  const next = current ? { ...current, status: 'pending' } : { ...HANDOFF_TASK };
  try {
    writeFileSync(path, JSON.stringify(next, null, 2), 'utf8');
    log(
      current
        ? `handoff task #${HANDOFF_TASK_ID} set to pending`
        : `handoff task #${HANDOFF_TASK_ID} was missing — re-created it as pending`,
    );
    return true;
  } catch (err) {
    log(`could not write the handoff task: ${err.message}`);
    return false;
  }
}

/** Rewrite the repo marker file so it carries a fresh timestamp. */
function deliverViaMarkerFile() {
  const body = `<!-- handed-off at ${new Date().toISOString()} by finalize-handoff-watchdog.mjs -->
# Handoff — pick up the CityFix finalization plan

**From:** the other Puku CLI session (the one auditing and planning)
**To:** the \`ancient-jumping-bear\` session (PID ${TARGET_PID}, session id \`${TARGET_SESSION_ID}\`)
**Handed off at:** ${new Date().toISOString()}

---

## The instruction

The user asked that, once the ward-aware-report-location work finishes, this
session starts the finalization work **using subagent-driven development**.

> "when the other puku session finishes work, tell it to start working on the
> finalize.md work with subagent driven development, do not commit or push
> anything without user verification"

Puku CLI has no cross-session messaging for standalone local sessions (the
\`teams/<team>/inboxes/\` mailbox is only polled by sessions running in a
team), so the instruction is delivered two ways:

1. **This file**, in the repo — visible in \`git status\` and in the working
   tree on your next turn.
2. **Task #${HANDOFF_TASK_ID}** in your own task queue
   (\`~/.puku-cli/tasks/${TARGET_SESSION_ID}/${HANDOFF_TASK_ID}.json\`). The CLI
   injects a \`task_reminder\` into your prompt every 10 turns, listing your
   queue's tasks as \`#<id>. [status] <subject>\`.

## What to do

Read **\`finalize.md\`** at the repo root — 64 KB, 8 phases, each of the user's
six requests expanded into concrete, verifiable changes.

Work it **top to bottom, using subagent-driven development**: decompose each
phase into small tasks, dispatch a subagent per task, and verify each
subagent's output before accepting it.

Suggested order (severity-first — \`finalize.md\` §0 explains why):

| # | Section | Why now |
|---|---|---|
| 1 | §6 Bugs (BUG-1..BUG-9) | BUG-1 (the login rate limiter) is a live production bug; BUG-8 (\`SessionProvider\` false logout) makes the app look broken |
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
  hand on Windows. See \`finalize.md\` §7 and the \`regenerate-baselines.yml\`
  workflow.
- The environment contract in \`finalize.md\` §7 (\`CITYFIX_SEED_NOW\`,
  \`DEV_SKIP_WEBAUTHN\`, real mode = the local Postgres) applies to any local
  test run you do.

## Two findings to start from

Both are already measured — do not re-derive them:

1. **\`lib/platform/rate-limit.ts\` locks out the 5th login from one IP.**
   Burst capacity is 4 in dev, **1 in production**. Measured: logins 1–4 →
   \`200\`, logins 5 and 6 → \`429 rate_limited\`. This is the root cause of the
   "citizen sees resolved" and "citizen rates the resolution" gaps in
   \`tests/28-role-walkthrough.spec.ts\`, and it locks out real users behind a
   shared NAT.
2. **Two unit tests are red** in \`tests/unit/ward-aware-location-regression.test.ts\`
   — they read \`components/MapView.tsx\` for the ward layer ids, but those
   constants moved to \`lib/map/ward-layers.ts\`. The refactor is correct; the
   assertions are stale.
`;
  try {
    writeFileSync(MARKER_PATH, body, 'utf8');
    log(`marker file refreshed: ${MARKER_PATH}`);
    return true;
  } catch (err) {
    log(`marker file write failed: ${err.message}`);
    return false;
  }
}

/**
 * Unregister the scheduled task so the handoff happens only once.
 *
 * A repeating nudge is wrong here: the other session would be told to start
 * the finalization plan on every tick, which would pile reminders onto a
 * session that is already working through the plan. The watchdog is a
 * one-shot trigger, so it removes itself once it has fired.
 *
 * WHY IT SEARCHES RATHER THAN DELETING ONE HARDCODED NAME
 * --------------------------------------------------------
 * The first version deleted only `SCHEDULED_TASK_NAME`. That failed in
 * practice: a leftover registration under a DIFFERENT name (left by the
 * self-removal test) was the one actually firing every 5 minutes, so the
 * hardcoded delete missed it and the watchdog kept re-delivering the handoff
 * on every tick — exactly the repeated-nudge failure this is meant to
 * prevent.
 *
 * So it now finds every scheduled task whose action invokes THIS script and
 * removes all of them. That is correct regardless of what the task happens
 * to be named.
 */
function uninstallSelf() {
  let removed = [];
  let failed = [];
  for (const name of findScheduledTasksRunningThisScript()) {
    try {
      execFileSync('schtasks.exe', ['/delete', '/tn', name, '/f'], { stdio: 'ignore' });
      removed.push(name);
    } catch (err) {
      failed.push(`${name} (${err.message.trim()})`);
    }
  }
  if (removed.length > 0) {
    log(
      `scheduled task(s) removed: ${removed.join(', ')} — the handoff was a one-shot trigger`,
    );
  }
  if (failed.length > 0) {
    log(
      `could not remove: ${failed.join('; ')}. ` +
        `Remove by hand with: schtasks /delete /tn "<name>" /f`,
    );
  }
  if (removed.length === 0 && failed.length === 0) {
    log('no scheduled task invoking this script was found — nothing to remove');
  }
}

/**
 * The names of every scheduled task whose action invokes this script.
 *
 * Matched on the script's own path, so a task registered under any name
 * (including a leftover from a test) is found.
 *
 * PARSING NOTE — the column layout matters. `schtasks /query /fo csv /v`
 * emits:
 *   "HostName","TaskName","Next Run Time",...,"Task To Run",...
 * `HostName` is the FIRST column and `TaskName` is the SECOND. An earlier
 * version read the first field as the task name and so tried to delete a
 * task called `BS853` (the machine's hostname) — the real scheduled tasks
 * were never removed, and the watchdog re-delivered the handoff on every
 * tick. The column index is now taken from the header row.
 */
function findScheduledTasksRunningThisScript() {
  const names = [];
  let csv = '';
  try {
    csv = execFileSync(
      'schtasks.exe',
      ['/query', '/fo', 'csv', '/v'],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
  } catch {
    return names;
  }
  const rows = csv.split(/\r?\n/).filter((l) => l.trim());
  if (rows.length === 0) return names;

  const header = splitCsvRow(rows[0]);
  const nameIdx = header.findIndex((h) => h.trim() === 'TaskName');
  const actionIdx = header.findIndex((h) => h.trim() === 'Task To Run');
  if (nameIdx === -1 || actionIdx === -1) {
    log('could not locate the TaskName / "Task To Run" columns in schtasks output');
    return names;
  }

  const marker = 'finalize-handoff-watchdog.mjs';
  for (let r = 1; r < rows.length; r++) {
    const cells = splitCsvRow(rows[r]);
    const action = cells[actionIdx] ?? '';
    if (!action.includes(marker)) continue;
    const name = (cells[nameIdx] ?? '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/**
 * Split one CSV row into its fields.
 *
 * `schtasks` quotes every field and does not escape embedded quotes, so a
 * plain `split('","')` is adequate — but the first and last fields lose a
 * quote, which is why they are stripped explicitly.
 */
function splitCsvRow(line) {
  const cells = line.split('","');
  if (cells.length === 0) return [];
  cells[0] = cells[0].replace(/^"/, '');
  cells[cells.length - 1] = cells[cells.length - 1].replace(/"$/, '');
  return cells;
}

/**
 * The state file that records that the handoff was already delivered.
 *
 * Without it, a watchdog that CANNOT remove its own scheduled task would
 * re-deliver the handoff on every 5-minute tick — which is exactly what
 * happened on the first run: the leftover task fired again and again and
 * rewrote the marker file each time. The marker file made the second
 * delivery harmless, but the repeated nudges were wrong.
 *
 * The state file makes delivery idempotent. Delivering twice is then
 * impossible even if every removal mechanism fails.
 */
const STATE_PATH =
  process.env.WATCHDOG_STATE_PATH ?? join(PUKU_HOME, 'finalize-handoff-watchdog.state');

function readState() {
  try {
    return JSON.parse(readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeState(state) {
  try {
    writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    log(`could not write the state file: ${err.message}`);
  }
}

/**
 * Is the handoff still visible to the target session?
 *
 * The delivery has two independent surfaces, and a delivery is only useful
 * while BOTH are in place:
 *
 *   1. task #22 in the target's own queue — this is what the CLI's
 *      `task_reminder` attachment reads (it re-reads the directory from disk
 *      on every check, so a file written here is picked up live);
 *   2. the repo marker file — visible in `git status` on the target's next
 *      turn.
 *
 * If either has been removed the other session will never learn about the
 * handoff, so the watcher treats that as a lost delivery and repairs it.
 */
function deliveryStillPresent() {
  const task = readTask(HANDOFF_TASK_ID);
  if (!task) {
    return { ok: false, detail: `task #${HANDOFF_TASK_ID} is no longer in the target's queue` };
  }
  if (!existsSync(MARKER_PATH)) {
    return { ok: false, detail: `the marker file ${MARKER_PATH} is gone` };
  }
  return { ok: true, detail: `task #${HANDOFF_TASK_ID} and the marker file are both present` };
}

function check() {
  // Idempotency gate: if the handoff was already delivered, do nothing.
  const state = readState();
  if (state?.delivered) {
    // In WATCH mode the job is meant to keep running, so it stays armed.
    // It only re-delivers if the delivery has since been LOST — the task
    // file removed from the target's queue, or the marker file deleted —
    // which is a real failure worth repairing, not a repeated nudge.
    if (WATCH_MODE) {
      const stillDelivered = deliveryStillPresent();
      if (stillDelivered.ok) {
        log(
          `already delivered at ${state.deliveredAt} — delivery still in place ` +
            `(${stillDelivered.detail}); staying armed as a watcher.`,
        );
        return { delivered: false, alreadyDelivered: true, state };
      }
      log(
        `already delivered at ${state.deliveredAt}, but the delivery is GONE ` +
          `(${stillDelivered.detail}) — re-delivering.`,
      );
      const redelivered = deliverViaTaskQueue() && deliverViaMarkerFile();
      if (redelivered) {
        writeState({
          ...state,
          delivered: true,
          deliveredAt: new Date().toISOString(),
          redeliveredAt: new Date().toISOString(),
          targetSessionId: TARGET_SESSION_ID,
        });
        log('HANDOFF RE-DELIVERED — the delivery had been lost; it is in place again.');
      }
      return { delivered: redelivered, alreadyDelivered: true, redelivered: true, state };
    }
    log(
      `already delivered at ${state.deliveredAt} — nothing to do. ` +
        `Remove the scheduled task if it still exists: schtasks /delete /tn "${SCHEDULED_TASK_NAME}" /f`,
    );
    // Still try to clean up a task that outlived its usefulness.
    uninstallSelf();
    return { delivered: false, alreadyDelivered: true, state };
  }

  const tasks = tasksFinished();
  const idle = sessionIdle();
  const alive = isTargetProcessAlive();

  log(
    `check: tasks=${tasks.ok ? 'DONE' : 'PENDING'} (${tasks.reason}); ` +
      `session=${idle.ok ? 'IDLE' : 'ACTIVE'} (${idle.reason}); ` +
      `process=${alive ? 'alive' : 'gone'}`,
  );

  if (!tasks.ok || !idle.ok) return { delivered: false, tasks, idle, alive };

  // The other session's work is done and it has stopped working.
  const delivered = deliverViaTaskQueue() && deliverViaMarkerFile();
  if (delivered) {
    writeState({
      delivered: true,
      deliveredAt: new Date().toISOString(),
      targetSessionId: TARGET_SESSION_ID,
    });
    log('HANDOFF DELIVERED — the other session has been told to do the rest of the task.');
    if (WATCH_MODE) {
      log('watch mode: staying armed — it will only re-deliver if the delivery is lost.');
    } else {
      uninstallSelf();
    }
  }
  return { delivered, tasks, idle, alive };
}

function install() {
  const script = 'C:/ZDrive Folders/E2E_Training/SafetyManagement/scripts/finalize-handoff-watchdog.mjs';
  const flag = WATCH_MODE ? ' --watch' : '';
  const cmd = `schtasks /create /tn "${SCHEDULED_TASK_NAME}" /tr "node \\"${script}\\"${flag}" /sc minute /mo 5 /f`;
  log('installing scheduled task:');
  log(`  ${cmd}`);
  log('run that command yourself, or use the Windows Task Scheduler UI.');
  return cmd;
}

function uninstall() {
  const cmd = `schtasks /delete /tn "${SCHEDULED_TASK_NAME}" /f`;
  log(`uninstalling: ${cmd}`);
  return cmd;
}

const arg = process.argv[2];
if (arg === '--status') {
  const tasks = tasksFinished();
  const idle = sessionIdle();
  const state = readState();
  console.log(
    JSON.stringify(
      {
        tasks,
        idle,
        alive: isTargetProcessAlive(),
        watchMode: WATCH_MODE,
        delivery: state?.delivered
          ? { delivered: true, deliveredAt: state.deliveredAt, stillPresent: deliveryStillPresent() }
          : { delivered: false },
      },
      null,
      2,
    ),
  );
} else if (arg === '--install') {
  console.log(install());
} else if (arg === '--uninstall') {
  console.log(uninstall());
} else {
  check();
}
