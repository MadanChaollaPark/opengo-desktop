import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('the release launcher has no build timestamp and repeats byte for byte', t => {
  const repo = resolve(import.meta.dirname, '..');
  const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';
  const outputs = [];
  for (let i = 0; i < 2; i++) {
    const stage = mkdtempSync(join(tmpdir(), 'OpenGo link '));
    t.after(() => rmSync(stage, { recursive: true, force: true }));
    const run = spawnSync(bash, ['-euc', `
      command -v x86_64-w64-mingw32-clang >/dev/null || exit 77
      repo="$1"
      stage="$PWD"
      app="$stage"
      source "$repo/scripts/build-windows.sh"
      build_windows_launcher
    `, 'test', repo.replaceAll('\\', '/')], { cwd: stage, windowsHide: true, encoding: 'utf8' });
    if (run.status === 77) return t.skip('LLVM-MinGW is required for two native builds');
    assert.equal(run.status, 0, run.error?.message || run.stderr);
    const bytes = readFileSync(join(stage, 'OpenGo.exe'));
    const pe = bytes.readUInt32LE(60);
    assert.equal(bytes.readUInt32LE(pe), 0x4550);
    assert.equal(bytes.readUInt32LE(pe + 8), 0, 'COFF TimeDateStamp');
    outputs.push(bytes);
  }
  assert.ok(outputs[0].equals(outputs[1]), 'the same launcher inputs produced different bytes');
});
