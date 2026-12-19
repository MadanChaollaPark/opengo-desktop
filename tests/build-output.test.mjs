import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';
const common = resolve(import.meta.dirname, '../scripts/common.sh').replaceAll('\\', '/');

function fixture(t, name) {
  const root = mkdtempSync(join(tmpdir(), 'OpenGo output '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const directory of ['stage', 'dist']) mkdirSync(join(root, directory));
  const output = join(root, 'dist', name);
  const digest = createHash('sha256').update('next').digest('hex');
  writeFileSync(join(root, 'stage', name), 'next');
  writeFileSync(output, 'prior');
  writeFileSync(output + '.sha256', 'prior checksum');
  const run = mode => spawnSync(bash, ['-euc', String.raw`
    export PATH="/usr/bin:$PATH"
    stage="$PWD/stage"
    dist="$PWD/dist"
    source "$1"
    mode="$2"
    artifact="$3"
    expected="$4  $artifact"
    if [[ "$mode" == failure ]]; then
        shasum() { return 19; }
    elif [[ "$mode" == invalid ]]; then
        shasum() {
            if [[ "$3" == --status ]]; then return 20; fi
            echo "truncated"
        }
    elif [[ "$5" == win32 ]]; then
        # MinGit lacks shasum. Check the exact inputs to each of the three calls.
        shasum() {
            [[ "$(<"$artifact")" == next ]] || return 1
            if [[ "$3" == --status ]]; then
                [[ "$4" == -c && "$(<"$5")" == "$expected" ]] || return 1
            else
                printf '%s\n' "$expected"
            fi
        }
    fi
    finish_package "$artifact"
  `, 'test', common, mode, name, digest, process.platform], { cwd: root, encoding: 'utf8', windowsHide: true });
  const result = () => [readFileSync(output, 'utf8'), readFileSync(output + '.sha256', 'utf8')];
  return { run, result, expected: ['next', digest + '  ' + name + '\n'] };
}

test('checksum creation and verification failures preserve the previous distribution pair', t => {
  const { run, result } = fixture(t, 'OpenGo-windows-x64.zip');
  for (const [mode, code] of [['failure', 19], ['invalid', 20]]) {
    const child = run(mode);
    assert.equal(child.status, code, child.stderr);
    assert.deepEqual(result(), ['prior', 'prior checksum']);
    assert.doesNotMatch(child.stdout, /Built/);
  }
});

test('a verified replacement keeps both the archive and its named checksum', t => {
  for (const name of ['OpenGo-arm64-local-test.dmg', 'OpenGo-windows-x64.zip']) {
    const { run, result, expected } = fixture(t, name);
    const child = run('success');
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /Built/);
    assert.deepEqual(result(), expected);
  }
});
