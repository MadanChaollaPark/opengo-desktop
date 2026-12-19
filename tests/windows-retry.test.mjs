import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const compiler = 'x86_64-w64-mingw32-clang';
test('Windows launcher retries failed servers, reports failed shutdown and drains final logs', {
  skip: process.platform !== 'win32',
}, t => {
  const build = join(import.meta.dirname, '..', '.build');
  mkdirSync(build, { recursive: true });
  const dir = mkdtempSync(join(build, 'Windows retry '));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  const executable = join(dir, 'retry.exe');
  const compiled = spawnSync(compiler, [
    '-std=c11', '-Wall', '-Wextra', '-Werror', '-municode',
    join(import.meta.dirname, 'fixtures/windows-retry.c'), '-o', executable,
    '-luser32', '-lshell32', '-lgdi32', '-lcomdlg32',
  ], { encoding: 'utf8', windowsHide: true });
  if (compiled.error?.code === 'ENOENT') return t.skip('LLVM-MinGW is required to compile the native launcher fixture.');
  if (compiled.error) throw compiled.error;
  assert.equal(compiled.status, 0, compiled.stderr);

  mkdirSync(join(dir, 'runtime'));
  mkdirSync(join(dir, 'resources'));
  copyFileSync(process.execPath, join(dir, 'runtime/node.exe'));
  writeFileSync(join(dir, 'resources/desktop-server.cjs'), [
    "const { writeSync } = require('node:fs');",
    "const { join } = require('node:path');",
    "const assert = require('node:assert/strict');",
    "const primary = process.env.OPENGO_FIXTURE === 'bad-close'",
    "  ? join(process.env.OPENGO_TEST_STATE_DIR, 'missing-primary.exe')",
    "  : join(__dirname, '../runtime/opencl/katago.exe');",
    "assert.equal(process.env.OPENGO_KATAGO_EXECUTABLE, primary);",
    "assert.equal(process.env.OPENGO_KATAGO_FALLBACK, join(__dirname, '../runtime/eigen/katago.exe'));",
    "const problems = {",
    "  busy: 'OPENGO_PORTS_BUSY 17471 17480\\n',",
    "  last: 'OPENGO_PORTS_BUSY 65535 65535\\r\\n',",
    "  invalid: 'OPENGO_PORTS_BUSY 0 1\\nOPENGO_PORTS_BUSY 90 89\\nOPENGO_PORTS_BUSY 65535 65536\\nOPENGO_PORTS_BUSY 1 9!\\n',",
    "  missing: 'OPENGO_MODULE_NOT_FOUND\\n',",
    "  module: 'OPENGO_INVALID_SERVER_MODULE\\n',",
    "  dependency: 'OPENGO_INVALID_SERVER_DEPENDENCY\\n',",
    "  web: 'OPENGO_INVALID_WEB_ASSETS\\n',",
    "  denied: 'OPENGO_LISTEN_DENIED\\n',",
    "  offline: 'OPENGO_LOOPBACK_UNAVAILABLE\\r\\n',",
    "};",
    "const problem = problems[process.env.OPENGO_FIXTURE];",
    "if (problem) { writeSync(1, problem); process.exit(1); }",
    "if (process.env.OPENGO_FIXTURE === 'fail') {",
    "  writeSync(1, 'Startup failed\\nOPENGO_READY http://127.0.0.1:17477/\\n');",
    "  process.exit(5);",
    "}",
    "if (process.env.OPENGO_FIXTURE === 'hang') writeSync(1, 'partial line');",
    "else writeSync(1, 'OPENGO_READY http://127.0.0.1:17478/\\n');",
    "process.stdin.on('end', () => {",
    "  if (process.env.OPENGO_FIXTURE === 'bad-close') process.exit(9);",
    "  if (process.env.OPENGO_FIXTURE === 'stuck-close') return setInterval(() => {}, 1000);",
    "  for (let i = 0; i < 64; ++i) writeSync(1, 'x'.repeat(4095) + '\\n');",
    "  writeSync(1, 'Clean shutdown\\n');",
    "});",
    "process.stdin.resume();",
  ].join('\n'));
  for (const [mode, message] of [
    ['bad-close', /local server exited with code 9 during shutdown/i],
    ['stuck-close', /local server shutdown timed out/i],
  ]) {
    const profile = join(dir, mode);
    const failed = spawnSync(executable, [], {
      env: { ...process.env, OPENGO_TEST_STATE_DIR: profile, OPENGO_SHUTDOWN_FIXTURE: mode,
        OPENGO_TEST_FORCE_FALLBACK: mode === 'bad-close' ? '1' : '0' },
      cwd: dir, windowsHide: true, timeout: 30000, encoding: 'utf8',
    });
    if (failed.error) throw failed.error;
    assert.equal(failed.status, 1, mode + ': ' + failed.stderr);
    assert.match(readFileSync(join(profile, 'server.log'), 'utf8'), message);
  }
  const state = join(dir, 'test profile');
  const result = spawnSync(executable, [], {
    env: { ...process.env, OPENGO_TEST_STATE_DIR: state, OPENGO_TEST_FORCE_FALLBACK: '0' }, cwd: dir,
    windowsHide: true, timeout: 60000, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(dir, 'saved-document'), 'utf8'), 'active');
  const log = readFileSync(join(state, 'server.log'), 'utf8');
  assert.ok(log.endsWith('Clean shutdown\n'), 'server did not finish writing before exit');
  const exited = code => '\nLocal server exited unexpectedly with code ' + code + '.\n';
  const attempts = log.split('\n--- Restarting local server ---\n');
  assert.match(attempts[0], /desktop-server\.cjs/);
  assert.doesNotMatch(log, /###/);
  assert.match(attempts[1], /desktop-server\.cjs/);
  assert.match(attempts[2], /node\.exe/);
  assert.match(attempts[3], /node\.exe.*Windows error \d+/);
  assert.deepEqual(attempts.slice(4), [
    'Startup failed\nOPENGO_READY http://127.0.0.1:17477/\n' + exited(5),
    'OPENGO_PORTS_BUSY 17471 17480\n' + exited(1),
    'OPENGO_PORTS_BUSY 65535 65535\r\n' + exited(1),
    'OPENGO_PORTS_BUSY 0 1\nOPENGO_PORTS_BUSY 90 89\nOPENGO_PORTS_BUSY 65535 65536\nOPENGO_PORTS_BUSY 1 9!\n' + exited(1),
    'OPENGO_MODULE_NOT_FOUND\n' + exited(1),
    'OPENGO_INVALID_SERVER_MODULE\n' + exited(1),
    'OPENGO_INVALID_SERVER_DEPENDENCY\n' + exited(1),
    'OPENGO_INVALID_WEB_ASSETS\n' + exited(1),
    'OPENGO_LISTEN_DENIED\n' + exited(1),
    'OPENGO_LOOPBACK_UNAVAILABLE\r\n' + exited(1),
    'Cleanup complete\n\nLocal server output closed before readiness.\n',
    'OPENGO_PORTS_BUSY 17471 17480\nCleanup complete\n' + exited(1),
    'partial line\nLocal server startup timed out.\n',
    'OPENGO_READY http://127.0.0.1:17478/\n' + exited(7),
    'OPENGO_READY http://127.0.0.1:17478/\n' + ('x'.repeat(4095) + '\n').repeat(64) + 'Clean shutdown\n',
  ]);
});
