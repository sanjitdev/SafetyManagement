/**
 * Test WATCH MODE — the persistent 5-minute job.
 *
 * The default mode is a ONE-SHOT: once the handoff is delivered the watchdog
 * deletes its own scheduled task, so a repeating nudge never piles up on a
 * session that is already working through the plan.
 *
 * WATCH MODE (`--watch`) is what the user actually asked for: "a job that
 * checks every 5 minutes". The job stays armed across ticks, but it must NOT
 * re-deliver on every tick. It re-delivers only when the delivery has been
 * LOST — the handoff task removed from the target's queue, or the repo marker
 * file deleted.
 *
 * This test drives the real script against a SCRATCH COPY of the task queue,
 * transcript, marker, state and log, via the WATCHDOG_* environment
 * overrides. The live task queue, the live marker file and the live state
 * file are never touched.
 *
 * Run: node scripts/test-watchdog-watch-mode.mjs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SCRIPT = 'C:/ZDrive Folders/E2E_Training/SafetyManagement/scripts/finalize-handoff-watchdog.mjs';
const REAL_TASK_DIR =
  'C:/Users/BS707/.puku-cli/tasks/ac94ec42-ac14-4820-a1c3-6d2b294cb529';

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

// ---- Scratch environment --------------------------------------------------
const tmp = mkdtempSync(join(tmpdir(), 'watchdog-watch-'));
const scratchTaskDir = join(tmp, 'tasks');
const scratchTranscript = join(tmp, 'transcript.jsonl');
const scratchMarker = join(tmp, 'marker.md');
const scratchState = join(tmp, 'state.json');
const scratchLog = join(tmp, 'log.txt');
mkdirSync(scratchTaskDir, { recursive: true });

// Copy the REAL task queue, mark the pre-handoff tasks completed. Task #22
// (the handoff task) is copied too — the watchdog needs it to exist in order
// to deliver.
for (const id of ['18', '19', '20', '21', '22']) {
  const o = JSON.parse(readFileSync(`${REAL_TASK_DIR}/${id}.json`, 'utf8'));
  if (['18', '19', '20', '21'].includes(id)) o.status = 'completed';
  writeFileSync(join(scratchTaskDir, `${id}.json`), JSON.stringify(o, null, 2), 'utf8');
}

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

const THROWAWAY = 'CityFix-WatchdogWatchModeTest';
function makeTask() {
  execFileSync('schtasks.exe', [
    '/create', '/tn', THROWAWAY, '/tr', `node "${SCRIPT}" --watch`, '/sc', 'minute', '/mo', '5', '/f',
  ]);
}
function removeTask() {
  try {
    execFileSync('schtasks.exe', ['/delete', '/tn', THROWAWAY, '/f'], { stdio: 'ignore' });
  } catch {}
}

function runWatch() {
  try {
    return execFileSync(process.execPath, [SCRIPT, '--watch'], { encoding: 'utf8', env });
  } catch (e) {
    return (e.stdout || '') + (e.stderr || '');
  }
}

// ---- 1. The first tick delivers and STAYS ARMED ----------------------------
console.log('--- tick 1: delivers, and does NOT remove the scheduled task ---');
makeTask();
check('throwaway scheduled task created', taskExists(THROWAWAY));

const out1 = runWatch();
console.log(out1.trim());
check('delivery reported', /HANDOFF DELIVERED/.test(out1));
check('the scheduled task was NOT removed (watch mode stays armed)', taskExists(THROWAWAY));
check('marker file written', existsSync(scratchMarker));
check('state file written', existsSync(scratchState));

const markerAfterFirst = readFileSync(scratchMarker, 'utf8');
const stateAfterFirst = JSON.parse(readFileSync(scratchState, 'utf8'));
check('state records the delivery', stateAfterFirst.delivered === true);

// ---- 2. A second tick must NOT re-deliver --------------------------------
console.log('\n--- tick 2: does not re-deliver, and stays armed ---');
const out2 = runWatch();
console.log(out2.trim());
check('second tick reports the delivery is still present', /still in place/.test(out2));
check('second tick did NOT re-deliver', !/HANDOFF DELIVERED/.test(out2));
check('second tick did not rewrite the marker file', readFileSync(scratchMarker, 'utf8') === markerAfterFirst);
check('the scheduled task is still armed after the second tick', taskExists(THROWAWAY));

// ---- 3. A third tick, still armed, still no re-delivery -------------------
console.log('\n--- tick 3: still armed, still no re-delivery ---');
const out3 = runWatch();
check('third tick did not re-deliver', !/HANDOFF DELIVERED/.test(out3));
check('the scheduled task is still armed after the third tick', taskExists(THROWAWAY));

// ---- 4. A LOST delivery is repaired --------------------------------------
console.log('\n--- tick 4: the marker file was deleted — the delivery is repaired ---');
rmSync(scratchMarker, { force: true });
const out4 = runWatch();
console.log(out4.trim());
check('the lost delivery is detected', /the delivery is GONE/.test(out4));
check('the delivery is re-made', /HANDOFF RE-DELIVERED/.test(out4));
check('the marker file is back', existsSync(scratchMarker));
check('the scheduled task is still armed', taskExists(THROWAWAY));

// ---- 5. A LOST HANDOFF TASK is repaired ----------------------------------
console.log('\n--- tick 5: the handoff task was deleted — the delivery is repaired ---');
rmSync(join(scratchTaskDir, '22.json'), { force: true });
const out5 = runWatch();
console.log(out5.trim());
check('the lost task is detected', /no longer in the target/.test(out5));
check('the delivery is re-made', /HANDOFF RE-DELIVERED/.test(out5));
check(
  'the handoff task is back in the queue',
  existsSync(join(scratchTaskDir, '22.json')),
);

// ---- 6. WITHOUT --watch the task is still removed (one-shot preserved) ----
console.log('\n--- one-shot mode is unchanged: no --watch means it removes itself ---');
const tmp2 = mkdtempSync(join(tmpdir(), 'watchdog-oneshot-'));
const taskDir2 = join(tmp2, 'tasks');
const transcript2 = join(tmp2, 'transcript.jsonl');
const marker2 = join(tmp2, 'marker.md');
const state2 = join(tmp2, 'state.json');
mkdirSync(taskDir2, { recursive: true });
for (const id of ['18', '19', '20', '21', '22']) {
  const o = JSON.parse(readFileSync(`${REAL_TASK_DIR}/${id}.json`, 'utf8'));
  if (['18', '19', '20', '21'].includes(id)) o.status = 'completed';
  writeFileSync(join(taskDir2, `${id}.json`), JSON.stringify(o, null, 2), 'utf8');
}
writeFileSync(
  transcript2,
  JSON.stringify({ type: 'assistant', timestamp: old, message: { content: [{ type: 'text', text: 'x' }] } }),
  'utf8',
);
const env2 = {
  ...process.env,
  WATCHDOG_TASK_DIR: taskDir2,
  WATCHDOG_TRANSCRIPT: transcript2,
  WATCHDOG_MARKER_PATH: marker2,
  WATCHDOG_STATE_PATH: state2,
  WATCHDOG_LOG_PATH: join(tmp2, 'log.txt'),
};
makeTask();
execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: env2 });
check('without --watch the scheduled task IS removed', !taskExists(THROWAWAY));
rmSync(tmp2, { recursive: true, force: true });

// ---- The REAL state must be untouched ------------------------------------
console.log('\n--- the real state is untouched ---');
check(
  'real task #20 status unchanged',
  JSON.parse(readFileSync(`${REAL_TASK_DIR}/20.json`, 'utf8')).status === 'in_progress',
);
check(
  'real task #22 still pending',
  JSON.parse(readFileSync(`${REAL_TASK_DIR}/22.json`, 'utf8')).status === 'pending',
);
check(
  'the real marker file is still present',
  existsSync('C:/ZDrive Folders/E2E_Training/SafetyManagement/FINALIZE-HANDOFF.md'),
);

removeTask();
rmSync(tmp, { recursive: true, force: true });

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
