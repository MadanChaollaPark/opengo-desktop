import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runReview } from './review-runner.mjs';

const app = resolve(process.argv[2] ?? '/Applications/OpenGo.app');
const testDir = await mkdtemp(join(tmpdir(), 'opengo-desktop-test-'));
const contents = join(app, 'Contents');
const resources = join(contents, 'Resources');
const helpers = join(contents, 'Helpers');
const bootstrap = join(resources, 'desktop-server.cjs');
const systemPath = '/usr/bin:/bin:/usr/sbin:/sbin';
const launchArguments = [join(helpers, 'node'), bootstrap];
const isolated = process.argv.includes('--isolate-homebrew');
if (isolated) {
  launchArguments.unshift('/usr/bin/sandbox-exec', '-p',
    '(version 1)(allow default)(deny file-read* (subpath "/opt/homebrew") (subpath "/usr/local"))');
}
const cpu = process.argv.includes('--force-fallback');
const child = spawn(launchArguments[0], launchArguments.slice(1), {
  env: {
    HOME: testDir, PATH: systemPath,
    OPENGO_STATE_DIR: testDir, OPENGO_DESKTOP_PORT: '0',
    OPENGO_KATAGO_EXECUTABLE: join(helpers, cpu ? 'missing-primary' : 'katago'),
    OPENGO_KATAGO_FALLBACK: join(helpers, 'katago-cpu'),
    OPENGO_KATAGO_MODEL: join(resources, 'model.bin.gz'),
  },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const exited = once(child, 'exit');
const ensureSuccess = async (response) => {
  assert.ok(response.ok, `HTTP ${response.status}`);
  return response;
};
const cutoff = AbortSignal.timeout(300000);

try {
  const output = createInterface({ input: child.stdout });
  const [firstLine] = await once(output, 'line', { signal: cutoff });
  assert.match(firstLine, /^OPENGO_READY http:\/\/127\.0\.0\.1:\d+\/$/);
  const origin = firstLine.slice('OPENGO_READY '.length);
  const request = (pathname, init) => fetch(origin + pathname, { ...init, signal: cutoff }).then(ensureSuccess);
  const page = await request('').then(response => response.text());
  assert.match(page, />Online play<\/button>/);
  for (const provider of ['pandanet', 'ogs', 'playok', 'kgs']) {
    await request('api/' + provider);
  }
  let state;
  do {
    state = await request('api/status').then(response => response.json());
    assert.doesNotMatch(state.setup.stage, /Downloading/);
    assert.notEqual(state.engine, 'error', state.message);
    if (state.engine !== 'ready') await delay(200, undefined, { signal: cutoff });
  } while (state.engine !== 'ready');
  assert.equal(state.backend, cpu ? 'eigen' : 'metal');
  const sample = join(dirname(fileURLToPath(import.meta.url)), 'sample.sgf');
  const stats = await runReview(origin, resources, sample, 12, cutoff);
  assert.equal(stats.positions, 17);
  assert.equal(stats.swings, 16);
  console.log('Offline review passed', state.backend, state.katagoVersion, stats);
} finally {
  child.stdin.end();
  const killTimer = setTimeout(() => child.kill('SIGKILL'), 10000);
  try {
    const [code, signal] = await exited;
    assert.equal(code, 0, `Desktop server exited on ${signal ?? code}`);
  } finally {
    clearTimeout(killTimer);
    await rm(testDir, { recursive: true, force: true });
  }
}
