import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const repo = resolve(import.meta.dirname, '..');
const bundle = join(repo, 'vendor/opengo.bundle');
const pin = readFileSync(join(repo, 'vendor/opengo.commit'), 'utf8').trim();
const script = join(repo, 'scripts/common.sh').replaceAll('\\', '/');
const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'OpenGo source 한글 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const vendor = join(dir, 'vendor');
  mkdirSync(vendor);
  mkdirSync(join(dir, 'stage'));
  mkdirSync(join(dir, 'resources/opengo'), { recursive: true });
  const file = join(vendor, 'opengo.bundle');
  copyFileSync(bundle, file);
  const run = marker => {
    writeFileSync(join(vendor, 'opengo.commit'), marker);
    return spawnSync(bash, ['-euc', `
      set -o pipefail
      repo="$PWD"
      stage="$repo/stage"
      resources="$repo/resources"
      source "$1"
      prepare_opengo
      extract_opengo
    `, 'test', script], {
      cwd: dir, encoding: 'utf8', windowsHide: true,
      env: { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'true' },
    });
  };
  return { dir, file, run };
}

test('a clean build extracts the pinned Git bytes even with automatic CRLF checkout', t => {
  const { dir, run } = fixture(t);
  const result = run(pin + '\r\n');
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  assert.equal(readFileSync(join(dir, 'resources/upstream.commit'), 'utf8'), pin + '\n');
  for (const file of ['app/web/index.html', 'app/server/server.js']) {
    const expected = execFileSync('git', ['-C', join(dir, 'stage/source.git'), 'show', pin + ':' + file]);
    assert.ok(readFileSync(join(dir, 'resources/opengo', file)).equals(expected), file);
  }
});

test('an existing older commit cannot silently replace the bundle tip', t => {
  const { dir, file, run } = fixture(t);
  const source = join(dir, 'history');
  execFileSync('git', ['clone', '--quiet', '--bare', '-b', 'main', file, source]);
  const previous = execFileSync('git', ['-C', source, 'rev-parse', 'main^'], { encoding: 'utf8' });
  const result = run(previous);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /bundle main is .*vendor\/opengo.commit pins/);
});

test('reject ambiguous source pins before extraction', t => {
  const { run } = fixture(t);
  for (const marker of [pin.slice(0, 10), pin + '\n' + pin, 'HEAD', '']) {
    const result = run(marker);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /single full commit ID/);
  }
});

test('a truncated Git pack cannot be packaged even with the correct header and pin', t => {
  const { file, run } = fixture(t);
  const data = readFileSync(file);
  writeFileSync(file, data.subarray(0, Math.floor(data.length / 2)));
  const result = run(pin + '\n');
  assert.ok(result.status > 0, result.stderr);
  assert.match(result.stderr, /fatal:|error:/i);
});
