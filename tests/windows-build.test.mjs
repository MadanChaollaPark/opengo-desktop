import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

test('the release launcher has no build timestamp and repeats byte for byte', async t => {
  const repo = resolve(import.meta.dirname, '..');
  const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';
  const stages = [];
  for (let i = 0; i < 2; i++) {
    const stage = mkdtempSync(join(tmpdir(), 'OpenGo link '));
    t.after(() => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }));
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
    stages.push({ stage, bytes });
  }
  assert.ok(stages[0].bytes.equals(stages[1].bytes), 'the same launcher inputs produced different bytes');
  if (process.platform !== 'win32') return;
  await t.test('the smoke test reports the startup failure before removing the temporary profile', () => {
    const { stage } = stages[0];
    const verify = expected => {
      const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', join(repo, 'tests/verify-windows.ps1'), '-App', stage], {
        encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, TEMP: stage, TMP: stage },
      });
      if (check.error) throw check.error;
      assert.equal(check.status, 1);
      const output = check.stdout + check.stderr;
      assert.match(output, /Launcher exited early/);
      assert.match(output, expected);
      assert.doesNotMatch(output, /unrelated log data/);
      assert.ok(!readdirSync(stage).some(entry => entry.startsWith('OpenGo test ')));
    };
    verify(/Missing or empty runtime\\node\.exe/);
    mkdirSync(join(stage, 'runtime'));
    mkdirSync(join(stage, 'resources'));
    copyFileSync(process.execPath, join(stage, 'runtime/node.exe'));
    writeFileSync(join(stage, 'resources/desktop-server.cjs'),
      "console.error('unrelated log data'); console.log('OPENGO_INVALID_WEB_ASSETS'); process.exitCode = 1;");
    verify(/OPENGO_INVALID_WEB_ASSETS/);
  });
});
