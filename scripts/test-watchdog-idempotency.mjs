/**
 * Test the two defects the first live run exposed.
 *
 * DEFECT 1 — REPEATED DELIVERY. The watchdog re-delivered the handoff on
 *   every 5-minute tick because it could not remove its own scheduled task.
 *   The fix is (a) delete EVERY scheduled task invoking this script, and
 *   (b) a state file that makes delivery idempotent.
 *
 * DEFECT 2 — WRONG TARGET ON DELETE. The old code deleted only one
 *   hardcoded task name, so it missed the task that was actually running.
 *   Worse, its CSV parser read the FIRST column (`HostName`, i.e.
 *   "BS853") as the task name. The fix locates the `TaskName` column from
 *   the header row.
 *
 * THE REAL STATE IS NEVER TOUCHED
 * -------------------------------
 * This test runs the real script against a SCRATCH COPY of the task queue
 * and transcript, via the WATCHDOG_* environment overrides. An earlier
 * version edited the live task files in place and restored them
 * afterwards — a failure mid-way left task #20 wrongly marked `completed`
 * in the live queue, corrupting real state. The scratch copy makes that
 * class of accident impossible.
 *
 * Run: node scripts/test-watchdog-idempotency.mjs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SCRIPT = 'C:/ZDrive Folders/E2E_Training/SafetyManagement/scripts/finalize-handoff-watchdog.mjs';
const THROWAWAY_A = 'CityFix-WatchdogIdemA';
const THROWAWAY_B = 'CityFix-WatchdogIdemB';

let failures = 0;
function check(label, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  — ' + extra : ''}`);
  if (!cond) failures++;
}

function taskExists(name) {
  try {
    execFileSync('schtasks.exe', ['/query', '/tn', name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeTask(name) {
  execFileSync('schtasks.exe', [
    '/create', '/tn', name, '/tr', `node "${SCRIPT}"`, '/sc', 'minute', '/mo', '5', '/f',
  ]);
}

function removeTask(name) {
  try {
    execFileSync('schtasks.exe', ['/delete', '/tn', name, '/f'], { stdio: 'ignore' });
  } catch {}
}

// ---- Scratch environment --------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), 'watchdog-idem-'));
const scratchTaskDir = join(tmp, 'tasks');
const scratchTranscript = join(tmp, 'transcript.jsonl');
const scratchMarker = join(tmp, 'marker.md');
const scratchState = join(tmp, 'state.json');
const scratchLog = join(tmp, 'log.txt');
mkdirSync(scratchTaskDir, { recursive: true });

// Copy the REAL task queue, then mark the pre-handoff tasks completed.
const REAL_TASK_DIR =
  'C:/Users/BS707/.puku-cli/tasks/ac94ec42-ac14-4820-a1c3-6d2b294cb529';
for (const id of ['18', '19', '20', '21', '22']) {
  const o = JSON.parse(readFileSync(`${REAL_TASK_DIR}/${id}.json`, 'utf8'));
  if (['18', '19', '20', '21'].includes(id)) o.status = 'completed';
  writeFileSync(join(scratchTaskDir, `${id}.json`), JSON.stringify(o, null, 2), 'utf8');
}

// A transcript whose last activity is old enough to count as idle.
const old = new Date(Date.now() - 60 * 60_000).toISOString();
writeFileSync(
  scratchTranscript,
  JSON.stringify({ type: 'assistant', timestamp: old, message: { content: [{ type: 'text', text: 'x' }] } }),
  'utf8',
);

const env = {
  ...process.env,
  WATCHDOG_TASK_DIR: scratchTaskDir,
  WATCHDOG_TRANSCRIPT: scratchTranscript,
  WATCHDOG_MARKER_PATH: scratchMarker,
  WATCHDOG_STATE_PATH: scratchState,
  WATCHDOG_LOG_PATH: scratchLog,
};

// ---- DEFECT 2: two throwaway tasks, both must be removed ----------------
console.log('--- defect 2: every scheduled task invoking this script is removed ---');
makeTask(THROWAWAY_A);
makeTask(THROWAWAY_B);
check('throwaway A created', taskExists(THROWAWAY_A));
check('throwaway B created', taskExists(THROWAWAY_B));

const out1 = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
console.log(out1.trim());
check('delivery reported', /HANDOFF DELIVERED/.test(out1));
check('throwaway A removed', !taskExists(THROWAWAY_A));
check('throwaway B removed', !taskExists(THROWAWAY_B));
check('state file written', existsSync(scratchState));
check('marker file written to the scratch path', existsSync(scratchMarker));

// ---- DEFECT 1: a second run must NOT re-deliver -------------------------
console.log('\n--- defect 1: a second run does not re-deliver ---');
const markerAfterFirst = readFileSync(scratchMarker, 'utf8');
makeTask(THROWAWAY_A);
const out2 = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
console.log(out2.trim());
check('second run reports it was already delivered', /already delivered at/.test(out2));
check('second run did NOT re-deliver', !/HANDOFF DELIVERED/.test(out2));
check(
  'marker file was not rewritten by the second run',
  readFileSync(scratchMarker, 'utf8') === markerAfterFirst,
);
check('leftover task still cleaned up on the second run', !taskExists(THROWAWAY_A));

// ---- A THIRD RUN, with no scheduled task at all --------------------------
console.log('\n--- a third run with nothing to clean up ---');
const out3 = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
check('third run is still idempotent', /already delivered at/.test(out3));
check('third run did not re-deliver', !/HANDOFF DELIVERED/.test(out3));

// ---- The REAL state must be untouched ------------------------------------
console.log('\n--- the real state is untouched ---');
const real20 = JSON.parse(readFileSync(`${REAL_TASK_DIR}/20.json`, 'utf8'));
check('real task #20 status unchanged', real20.status === 'in_progress', `status=${real20.status}`);
check('real task #22 still pending', JSON.parse(readFileSync(`${REAL_TASK_DIR}/22.json`, 'utf8')).status === 'pending');

removeTask(THROWAWAY_A);
removeTask(THROWAWAY_B);
rmSync(tmp, { recursive: true, force: true });

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
