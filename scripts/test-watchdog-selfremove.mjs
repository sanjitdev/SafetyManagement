/**
 * Prove the watchdog's self-removal actually removes the scheduled task.
 *
 * The cleanup runs only after the handoff fires, which will not happen while
 * the other session is working. So the removal path is exercised here
 * against a THROWAWAY scheduled task and a SCRATCH copy of the state.
 *
 * The real task queue, the real transcript, the real marker file and the
 * real scheduled task are never touched — the scratch copies are supplied
 * through the WATCHDOG_* environment overrides. An earlier version of this
 * test edited the live task files in place and restored them afterwards; a
 * failure mid-way left task #20 wrongly marked `completed` in the live
 * queue. This version cannot do that.
 *
 * Run: node scripts/test-watchdog-selfremove.mjs
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const SCRIPT = 'C:/ZDrive Folders/E2E_Training/SafetyManagement/scripts/finalize-handoff-watchdog.mjs';
const THROWAWAY = 'CityFix-WatchdogSelfRemoveTest';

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

// 1. Create the throwaway scheduled task.
execFileSync('schtasks.exe', [
  '/create', '/tn', THROWAWAY, '/tr', `node "${SCRIPT}"`, '/sc', 'minute', '/mo', '5', '/f',
]);
check('throwaway scheduled task created', taskExists(THROWAWAY));

// 2. Scratch state: a task queue with every pre-handoff task completed and
//    a transcript that has been idle long enough.
const tmp = mkdtempSync(join(tmpdir(), 'watchdog-selfremove-'));
const scratchTaskDir = join(tmp, 'tasks');
const scratchTranscript = join(tmp, 'transcript.jsonl');
const scratchMarker = join(tmp, 'marker.md');
const scratchState = join(tmp, 'state.json');
const scratchLog = join(tmp, 'log.txt');
mkdirSync(scratchTaskDir, { recursive: true });

const REAL_TASK_DIR =
  'C:/Users/BS707/.puku-cli/tasks/ac94ec42-ac14-4820-a1c3-6d2b294cb529';
for (const id of ['18', '19', '20', '21', '22']) {
  const o = JSON.parse(readFileSync(`${REAL_TASK_DIR}/${id}.json`, 'utf8'));
  if (['18', '19', '20', '21'].includes(id)) o.status = 'completed';
  writeFileSync(join(scratchTaskDir, `${id}.json`), JSON.stringify(o, null, 2), 'utf8');
}
const old = new Date(Date.now() - 40 * 60_000).toISOString();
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

// 3. Run the real script against the scratch state.
let out = '';
let exitCode = 0;
try {
  out = execFileSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
} catch (e) {
  out = (e.stdout || '') + (e.stderr || '');
  exitCode = e.status ?? 1;
}

console.log('\n--- watchdog output ---');
console.log(out.trim());
console.log('--- end ---\n');

check('watchdog reported the handoff as delivered', /HANDOFF DELIVERED/.test(out));
check('watchdog exited cleanly', exitCode === 0, `exit ${exitCode}`);
check('scheduled task was removed', !taskExists(THROWAWAY));
check('marker file was rewritten', existsSync(scratchMarker));
check(
  'marker file carries the handoff timestamp',
  /handed-off at \d{4}-\d{2}-\d{2}T/.test(readFileSync(scratchMarker, 'utf8')),
);
check('state file written', existsSync(scratchState));

// 4. The real state must be untouched.
check(
  'real task #20 status unchanged',
  JSON.parse(readFileSync(`${REAL_TASK_DIR}/20.json`, 'utf8')).status === 'in_progress',
);
check(
  'real task #22 still pending',
  JSON.parse(readFileSync(`${REAL_TASK_DIR}/22.json`, 'utf8')).status === 'pending',
);

rmSync(tmp, { recursive: true, force: true });
try {
  execFileSync('schtasks.exe', ['/delete', '/tn', THROWAWAY, '/f'], { stdio: 'ignore' });
} catch {}

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`);
process.exit(failures === 0 ? 0 : 1);
