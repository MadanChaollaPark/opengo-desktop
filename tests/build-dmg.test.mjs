import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const archive = 'expected archive contents';
const checksum = createHash('sha256').update(archive).digest('hex');

function fixture(t) {
  const build = join(import.meta.dirname, '..', '.build');
  mkdirSync(build, { recursive: true });
  const dir = mkdtempSync(join(build, 'archive-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'downloads'));
  mkdirSync(join(dir, 'stage'));
  const cached = join(dir, 'downloads', 'fixture.tar.gz');
  const source = join(dir, 'local source');
  // Exercise real curl and shasum without contacting a download host.
  const run = () => spawnSync('/bin/bash', ['-euc', `
    set -o pipefail
    downloads="$PWD/downloads"
    stage="$PWD/stage"
    source "$1"
    verified_archive fixture.tar.gz "$2" "$3"
  `, 'test', join(import.meta.dirname, '../scripts/build-dmg.sh'), pathToFileURL(source).href, checksum], {
    cwd: dir, encoding: 'utf8', env: { HOME: dir, PATH: '/usr/bin:/bin' },
  });
  return { cached, source, run };
}

test('a missing archive is downloaded and verified', t => {
  const { cached, source, run } = fixture(t);
  writeFileSync(source, archive);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(cached, 'utf8'), archive);
});

test('a corrupt archive is repaired once and reused offline', t => {
  const { cached, source, run } = fixture(t);
  writeFileSync(cached, 'truncated');
  writeFileSync(source, archive);
  const repair = run();
  assert.equal(repair.status, 0, repair.stderr);
  assert.match(repair.stderr, /fixture\.tar\.gz.*Downloading again/);
  assert.equal(readFileSync(cached, 'utf8'), archive);

  rmSync(source);
  const reuse = run();
  assert.equal(reuse.status, 0, reuse.stderr);
});

test('a bad replacement never overwrites the cache', t => {
  const { cached, source, run } = fixture(t);
  writeFileSync(cached, 'truncated');
  writeFileSync(source, 'wrong download');
  const result = run();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /stage\/fixture\.tar\.gz: FAILED/);
  assert.equal(readFileSync(cached, 'utf8'), 'truncated');
});

test('a failed download leaves the existing cache entry untouched', t => {
  const { cached, run } = fixture(t);
  writeFileSync(cached, 'truncated');
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /curl:/);
  assert.equal(readFileSync(cached, 'utf8'), 'truncated');
});
