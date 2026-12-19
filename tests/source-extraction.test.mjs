import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const common = resolve(import.meta.dirname, '../scripts/common.sh').replaceAll('\\', '/');
const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'OpenGo sources '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['downloads', 'library', 'sources/library', 'first', 'second']) {
    mkdirSync(join(dir, name), { recursive: true });
  }
  const archive = join(dir, 'downloads/dependency.tar.gz');
  writeFileSync(join(dir, 'library/header.h'), 'header');
  writeFileSync(join(dir, 'library/LICENSE'), 'license');
  execFileSync('tar', ['-czf', archive, 'library'], { cwd: dir, windowsHide: true });
  const run = stage => spawnSync(bash, ['-euc', `
    export PATH="/usr/bin:$PATH"
    build="$PWD"
    downloads="$build/downloads"
    stage="$build/$2"
    source "$1"
    prepare_sources
    extract_source dependency.tar.gz library
    printf '%s' "$native" > "$stage/native-dir"
  `, 'test', common, stage], { cwd: dir, encoding: 'utf8', windowsHide: true });
  return { dir, archive, run };
}

test('stamped source changes and native build outputs stay isolated between builds', t => {
  const { dir, archive, run } = fixture(t);
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(join(dir, 'sources/library/.archive-sha'), digest + '\n');
  writeFileSync(join(dir, 'sources/library/LICENSE'), 'stale');

  for (const stage of ['first', 'second']) {
    const result = run(stage);
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    const source = join(dir, stage, 'sources/library');
    assert.equal(readFileSync(join(source, 'LICENSE'), 'utf8'), 'license');
    assert.equal(readFileSync(join(source, 'header.h'), 'utf8'), 'header');
    const native = readFileSync(join(dir, stage, 'native-dir'), 'utf8');
    assert.ok(native.endsWith('/' + stage + '/native'));
    writeFileSync(join(dir, stage, 'native/objects'), stage);
    rmSync(join(source, 'header.h'));
  }
  assert.equal(readFileSync(join(dir, 'sources/library/LICENSE'), 'utf8'), 'stale');
  assert.equal(readFileSync(join(dir, 'first/native/objects'), 'utf8'), 'first');
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), digest);
});

test('a failed extraction cannot silently reuse an older source tree', t => {
  const { dir, archive, run } = fixture(t);
  writeFileSync(join(dir, 'sources/library/header.h'), 'old header');
  writeFileSync(archive, 'truncated');
  const result = run('first');
  assert.ok(result.status > 0, result.stderr);
  assert.equal(readFileSync(join(dir, 'sources/library/header.h'), 'utf8'), 'old header');
});
