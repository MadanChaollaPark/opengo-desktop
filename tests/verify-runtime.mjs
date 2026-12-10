import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
const child = spawn(launchArguments[0], launchArguments.slice(1), {
  env: {
    HOME: testDir, PATH: systemPath,
    OPENGO_STATE_DIR: testDir, OPENGO_DESKTOP_PORT: '0',
    OPENGO_KATAGO_EXECUTABLE: join(helpers, 'katago'),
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
  let downloaded = false;
  do {
    state = await request('api/status').then(response => response.json());
    if (state.setup.stage === 'Downloading KataGo network' && state.setup.progress > 0.05) downloaded = true;
    assert.notEqual(state.engine, 'error', state.message);
    if (state.engine !== 'ready') await delay(200, undefined, { signal: cutoff });
  } while (state.engine !== 'ready');
  assert.ok(downloaded, 'a fresh state directory should report download progress');
  assert.equal(state.backend, 'eigen');
  console.log('Fresh model download and packaged KataGo startup passed.');

  const fromApp = module => import(pathToFileURL(join(resources, 'opengo/app/web/js', module)));
  const { parseSgf } = await fromApp('sgf.mjs');
  const { Game } = await fromApp('game.mjs');
  const { analysisSegments } = await fromApp('review.mjs');
  const sample = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'sample.sgf'), 'utf8');
  const game = new Game(parseSgf(sample)[0]);
  const segments = analysisSegments(game, game.line());
  assert.equal(segments.length, 1, 'the bundled sample is one continuous review segment');
  const [segment] = segments;
  const query = {
    ...segment.body, id: 'desktop-verify-sgf', maxVisits: 12,
    analyzeTurns: [...segment.targets.keys()],
  };
  assert.equal(query.analyzeTurns.length, 17);

  const stream = await request('api/events');
  await request('api/analyze', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query),
  });
  const finals = new Map();
  let buffered = '';
  for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
    buffered += chunk;
    const messages = buffered.split('\n\n');
    buffered = messages.pop();
    for (const message of messages) {
      const [, payload] = /^event: analysis\ndata: (.+)$/m.exec(message) ?? [];
      if (!payload) continue;
      const result = JSON.parse(payload);
      if (result.id !== query.id || result.isDuringSearch) continue;
      assert.ok(result.rootInfo.visits >= 1);
      assert.ok(Number.isFinite(result.rootInfo.winrate));
      assert.ok(Number.isFinite(result.rootInfo.scoreLead));
      finals.set(result.turnNumber, result);
    }
    if (finals.size === query.analyzeTurns.length) break;
  }
  assert.deepEqual([...finals.keys()].sort((a, b) => a - b), query.analyzeTurns);
  console.log(`Real SGF review passed for ${finals.size} positions with KataGo ${state.katagoVersion}.`);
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
