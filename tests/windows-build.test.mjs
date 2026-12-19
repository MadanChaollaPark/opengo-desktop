import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { verifyWindowsLauncher } from './package-resources.mjs';

test('Windows ZIPs preserve exact bytes and ignore staging times, file order and executable bits', t => {
  const repo = resolve(import.meta.dirname, '..');
  const bash = process.env.OPENGO_TEST_BASH || '/bin/bash';
  const build = (reverse, payload) => {
    const stage = mkdtempSync(join(tmpdir(), 'OpenGo ZIP 한글 '));
    t.after(() => rmSync(stage, { recursive: true, force: true, maxRetries: 3 }));
    const app = join(stage, 'OpenGo');
    mkdirSync(app);
    const files = [['OpenGo.exe', Buffer.from([0x4d, 0x5a, 0, 255, payload])], ['README.txt', 'first\r\nsecond\n']];
    for (const [name, data] of reverse ? files.reverse() : files) {
      const file = join(app, name);
      writeFileSync(file, data);
      const time = reverse ? 1600000000 : 1700000000;
      utimesSync(file, time, time);
      if (process.platform !== 'win32') chmodSync(file, reverse ? 0o755 : 0o644);
    }
    writeFileSync(join(stage, 'unrelated'), 'keep out');
    const run = spawnSync(bash, ['-euc', [
      'repo="$1"', 'stage="$PWD"', 'source "$repo/scripts/build-windows.sh"',
      'source "$repo/scripts/common.sh"', 'prepare_opengo', 'archive_windows OpenGo.zip',
    ].join('\n'), 'test', repo.replaceAll('\\', '/')], {
      cwd: stage, windowsHide: true, encoding: 'utf8', env: { ...process.env, TZ: reverse ? 'UTC+8' : 'UTC-9' },
    });
    assert.equal(run.status, 0, run.error?.message || run.stderr);
    mkdirSync(join(stage, 'check'));
    const unzip = process.platform === 'win32'
      ? spawnSync('tar.exe', ['-xf', 'OpenGo.zip', '-C', 'check'], { cwd: stage, windowsHide: true })
      : spawnSync('unzip', ['-q', 'OpenGo.zip', '-d', 'check'], { cwd: stage });
    assert.equal(unzip.status, 0, unzip.stderr?.toString());
    assert.deepEqual(readdirSync(join(stage, 'check')), ['OpenGo']);
    for (const [name, data] of files) {
      assert.deepEqual(readFileSync(join(stage, 'check/OpenGo', name)), Buffer.from(data));
    }
    return readFileSync(join(stage, 'OpenGo.zip'));
  };
  const first = build(false, 1);
  assert.deepEqual(first, build(true, 1));
  assert.notDeepEqual(first, build(true, 2));
});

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
  await t.test('the launcher must identify OpenGo and match the packaged release version', () => {
    const { stage, bytes } = stages[0];
    const file = join(stage, 'stale.exe');
    verifyWindowsLauncher(join(stage, 'OpenGo.exe'), repo);
    const damage = (offset, error, mask = 1) => {
      const changed = Buffer.from(bytes);
      changed[offset] ^= mask;
      writeFileSync(file, changed);
      assert.throws(() => verifyWindowsLauncher(file, repo), error);
    };
    for (const field of ['ProductName', 'OriginalFilename', 'FileVersion', 'ProductVersion']) {
      const key = Buffer.from(field + '\0', 'utf16le');
      const at = bytes.indexOf(key);
      assert.ok(at > 0);
      damage(Math.ceil((at + key.length) / 4) * 4, new RegExp(field));
      damage(at - 5, new RegExp('invalid ' + field));
    }
    const fixed = bytes.indexOf(Buffer.from('bd04effe00000100', 'hex'));
    assert.ok(fixed > 0);
    damage(fixed + 8, /numeric FileVersion/);
    damage(fixed + 20, /numeric ProductVersion/);
    damage(fixed, /VS_FIXEDFILEINFO/);
    const header = bytes.indexOf(Buffer.from('VS_VERSION_INFO\0', 'utf16le'));
    assert.ok(header > 6);
    damage(header, /missing VERSIONINFO/);
    damage(header - 5, /truncated VERSIONINFO/, 0x80);
  });
  if (process.platform !== 'win32') return;
  // Allow the PowerShell readiness (45 s) and Quit (15 s) checks to fail
  // normally, including on a busy machine starting Windows PowerShell.
  const smokeTimeout = 120000;
  await t.test('the smoke test reports the startup failure before removing the temporary profile', () => {
    const { stage } = stages[0];
    const verify = expected => {
      const check = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', join(repo, 'tests/verify-windows.ps1'), '-App', stage], {
        encoding: 'utf8', windowsHide: true, timeout: smokeTimeout, env: { ...process.env, TEMP: stage, TMP: stage },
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
  await t.test('Windows smoke checks keep the sample and select the requested long-game depths', () => {
    const { stage } = stages[1];
    mkdirSync(join(stage, 'runtime'));
    mkdirSync(join(stage, 'resources'));
    copyFileSync(process.execPath, join(stage, 'runtime/node.exe'));
    const script = join(stage, 'verify-windows.ps1');
    copyFileSync(join(repo, 'tests/verify-windows.ps1'), script);
    // Use the real launcher and PowerShell script, with a local ready server
    // and a recording runner so this test never needs a network or GPU.
    writeFileSync(join(stage, 'resources/desktop-server.cjs'), [
      "const fs = require('node:fs');",
      // A killed PowerShell parent cannot send Quit. End the fixture first
      // so the test-mode launcher also exits and releases its directory.
      "const remaining = Number(process.env.OPENGO_FIXTURE_DEADLINE) - Date.now();",
      "setTimeout(() => process.exit(1), Math.max(1, remaining)).unref();",
      "fs.mkdirSync('engine');",
      "fs.writeFileSync('engine/desktop-v1.json', JSON.stringify({slot:'primary',backend:'eigen'}));",
      "const server = require('node:http').createServer((req,res) => {",
      "  if (req.url === '/') return res.writeHead(200, {'Content-Type':'text/html'}).end('<button>Online play</button>');",
      "  res.setHeader('Content-Type','application/json');",
      "  res.end(JSON.stringify({engine:'ready',backend:'eigen'}));",
      "});",
      "server.listen(0, '127.0.0.1', () => console.log('OPENGO_READY http://127.0.0.1:' + server.address().port + '/'));",
      "process.stdin.on('end', () => server.close());",
      "process.stdin.resume();",
    ].join('\n'));
    writeFileSync(join(stage, 'review-runner.mjs'), "console.log('REVIEW', ...process.argv.slice(-2));");
    const verify = (...args) => {
      const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', script, '-App', stage, ...args], {
        encoding: 'utf8', windowsHide: true, timeout: smokeTimeout,
        env: { ...process.env, TEMP: stage, TMP: stage, OPENGO_FIXTURE_DEADLINE: String(Date.now() + 90000) },
      });
      if (result.error) throw result.error;
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout.match(/REVIEW \d+ \d+/g);
    };
    assert.deepEqual(verify('-LongGameVisits', '4'), ['REVIEW 12 16', 'REVIEW 4 200']);
    assert.deepEqual(verify('-LongGame'), ['REVIEW 12 16', 'REVIEW 24 200', 'REVIEW 125 200']);
    assert.deepEqual(verify(), ['REVIEW 12 16']);
    const orphan = spawnSync(join(stage, 'OpenGo.exe'), ['--test'], {
      windowsHide: true, timeout: smokeTimeout, env: { ...process.env,
        OPENGO_TEST_STATE_DIR: join(stage, 'abandoned'), OPENGO_FIXTURE_DEADLINE: '0' },
    });
    if (orphan.error) throw orphan.error;
    assert.equal(orphan.status, 1);
    assert.match(readFileSync(join(stage, 'abandoned/server.log'), 'utf8'), /exited unexpectedly with code 1/);
  });
});
