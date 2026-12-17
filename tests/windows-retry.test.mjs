import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const compiler = 'x86_64-w64-mingw32-clang';
test('Windows launcher retries failed servers and drains large shutdown logs without a forced exit', {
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
    "const problems = {",
    "  busy: 'OPENGO_PORTS_BUSY 17471 17480\\n',",
    "  last: 'OPENGO_PORTS_BUSY 65535 65535\\r\\n',",
    "  invalid: 'OPENGO_PORTS_BUSY 0 1\\nOPENGO_PORTS_BUSY 90 89\\nOPENGO_PORTS_BUSY 65535 65536\\nOPENGO_PORTS_BUSY 1 9!\\n',",
    "  missing: 'OPENGO_MODULE_NOT_FOUND\\n',",
    "  module: 'OPENGO_INVALID_SERVER_MODULE\\n',",
    "  dependency: 'OPENGO_INVALID_SERVER_DEPENDENCY\\n',",
    "  web: 'OPENGO_INVALID_WEB_ASSETS\\n',",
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
    "  for (let i = 0; i < 64; ++i) writeSync(1, 'x'.repeat(4095) + '\\n');",
    "  writeSync(1, 'Clean shutdown\\n');",
    "});",
    "process.stdin.resume();",
  ].join('\n'));
  const state = join(dir, 'test profile');
  const result = spawnSync(executable, [], {
    env: { ...process.env, OPENGO_TEST_STATE_DIR: state }, cwd: dir,
    windowsHide: true, timeout: 60000, encoding: 'utf8',
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const log = readFileSync(join(state, 'server.log'), 'utf8');
  assert.ok(log.endsWith('Clean shutdown\n'), 'server did not finish writing before exit');
  assert.deepEqual(log.split('\n--- Restarting local server ---\n'), [
    'Startup failed\nOPENGO_READY http://127.0.0.1:17477/\n',
    'OPENGO_PORTS_BUSY 17471 17480\n',
    'OPENGO_PORTS_BUSY 65535 65535\r\n',
    'OPENGO_PORTS_BUSY 0 1\nOPENGO_PORTS_BUSY 90 89\nOPENGO_PORTS_BUSY 65535 65536\nOPENGO_PORTS_BUSY 1 9!\n',
    'OPENGO_MODULE_NOT_FOUND\n',
    'OPENGO_INVALID_SERVER_MODULE\n',
    'OPENGO_INVALID_SERVER_DEPENDENCY\n',
    'OPENGO_INVALID_WEB_ASSETS\n',
    'partial line',
    'OPENGO_READY http://127.0.0.1:17478/\n',
    'OPENGO_READY http://127.0.0.1:17478/\n' + ('x'.repeat(4095) + '\n').repeat(64) + 'Clean shutdown\n',
  ]);
});
