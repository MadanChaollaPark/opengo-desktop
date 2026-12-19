import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function testDirectory(t) {
  const build = join(import.meta.dirname, '..', '.build');
  mkdirSync(build, { recursive: true });
  const dir = mkdtempSync(join(build, 'desktop-ports-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function webFixture(dir) {
  const web = join(dir, 'opengo/app/web');
  for (const folder of ['js', 'css']) mkdirSync(join(web, folder), { recursive: true });
  const files = ['css/studio.css', 'js/board.mjs', 'js/studio.mjs', 'index.html'];
  const manifest = files.map(name => {
    const content = '/* 복기 ' + name + ' */\n';
    writeFileSync(join(web, name), content);
    return createHash('sha256').update(content).digest('hex') + '  ' + name + '\n';
  });
  writeFileSync(join(dir, 'web.sha256'), manifest.join(''));
}

// A busy Windows host can take over five seconds to start node.exe.
// Keep that allowance separate from the server's own shutdown deadline.
const startupTimeout = process.platform === 'win32' ? 20000 : 5000;

function serverOptions(t, env, timeout = startupTimeout) {
  const dir = testDirectory(t);
  webFixture(dir);
  const server = join(dir, 'opengo/app/server');
  mkdirSync(server, { recursive: true });
  copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(dir, 'desktop-server.cjs'));
  copyFileSync(new URL('./fixtures/port-server.cjs', import.meta.url), join(server, 'server.js'));
  return {
    cwd: dir, timeout, killSignal: 'SIGKILL',
    env: { HOME: dir, OPENGO_STATE_DIR: dir, OPENGO_KATAGO_EXECUTABLE: join(dir, 'unused'), ...env },
  };
}

function launch(t, env, timeout) {
  const child = spawnSync(process.execPath, ['desktop-server.cjs'], {
    ...serverOptions(t, env, timeout), encoding: 'utf8',
  });
  if (child.error) throw child.error;
  return child;
}

test('missing or damaged Studio files stop startup before binding or reporting readiness', t => {
  const options = serverOptions(t, {});
  const web = join(options.cwd, 'opengo/app/web');
  const manifest = join(options.cwd, 'web.sha256');
  for (const damage of [
    () => rmSync(join(web, 'index.html')),
    () => writeFileSync(join(web, 'css/studio.css'), ''),
    () => writeFileSync(join(web, 'js/studio.mjs'), 'corrupt'),
    () => rmSync(join(web, 'js/board.mjs')),
    () => rmSync(manifest),
    () => writeFileSync(manifest, readFileSync(manifest, 'utf8').split('  index.html')[0]),
    () => writeFileSync(manifest, readFileSync(manifest, 'utf8').replace('js/board.mjs', '../board.mjs')),
  ]) {
    damage();
    const failed = spawnSync(process.execPath, ['desktop-server.cjs'], { ...options, encoding: 'utf8' });
    assert.equal(failed.status, 1, failed.stderr);
    assert.equal(failed.stdout.trim(), 'OPENGO_INVALID_WEB_ASSETS');
    webFixture(options.cwd);
  }
  const repaired = spawnSync(process.execPath, ['desktop-server.cjs'], { ...options, encoding: 'utf8' });
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(repaired.stdout, /OPENGO_READY/);
});

test('Studio checksums cover every packaged module and stylesheet exactly once', t => {
  const options = serverOptions(t, {});
  const web = join(options.cwd, 'opengo/app/web');
  const manifest = join(options.cwd, 'web.sha256');
  const original = readFileSync(manifest, 'utf8');
  const board = original.split('\n').find(line => line.endsWith('  js/board.mjs')) + '\n';
  const attempt = () => spawnSync(process.execPath, ['desktop-server.cjs'], { ...options, encoding: 'utf8' });
  function expectFailure() {
    const failed = attempt();
    assert.equal(failed.status, 1, failed.stderr);
    assert.equal(failed.stdout.trim(), 'OPENGO_INVALID_WEB_ASSETS');
  }
  writeFileSync(manifest, original.replace(board, ''));
  expectFailure();
  writeFileSync(manifest, original + board);
  expectFailure();
  writeFileSync(manifest, original.replaceAll('\n', '\r\n'));
  writeFileSync(join(web, 'css/extra.css'), 'body {}');
  expectFailure();
  rmSync(join(web, 'css/extra.css'));
  writeFileSync(join(web, 'js/._board.mjs'), 'metadata');
  const repaired = attempt();
  assert.equal(repaired.status, 0, repaired.stderr);
  assert.match(repaired.stdout, /OPENGO_READY/);
});

test('the launcher type-checks against macOS process and errno APIs', { skip: process.platform !== 'darwin' }, t => {
  const dir = testDirectory(t);
  execFileSync('xcrun', [
    'swiftc', '-parse-as-library', '-typecheck', '-target', 'arm64-apple-macos14.0',
    '-module-cache-path', join(dir, 'cache'), join(import.meta.dirname, '../src/OpenGo.swift'),
  ], { env: { ...process.env, TMPDIR: dir, HOME: dir }, stdio: 'pipe' });
});

test('the launcher handles failures, reveals the log, and offers About, Retry, Open and Copy Address', { skip: process.platform !== 'darwin' }, async t => {
  const dir = testDirectory(t);
  const env = { ...process.env, TMPDIR: dir, HOME: dir, CFFIXED_USER_HOME: dir };
  // Compile the fixture in the same file for private access, removing only the app entry point.
  const launcher = readFileSync(new URL('../src/OpenGo.swift', import.meta.url), 'utf8');
  const fixture = readFileSync(new URL('./fixtures/launcher-retry.swift', import.meta.url), 'utf8');
  const source = join(dir, 'main.swift');
  const executable = join(dir, 'launcher-retry');
  writeFileSync(source, launcher.replace(/^@main$/m, '') + '\n' + fixture);
  execFileSync('xcrun', [
    'swiftc', '-target', 'arm64-apple-macos14.0', '-module-cache-path', join(dir, 'cache'),
    source, '-o', executable,
  ], { env, stdio: 'pipe' });

  for (const heldOpen of [false, true]) {
    const scenario = heldOpen ? 'without waiting forever for EOF' : 'as soon as EOF arrives';
    await t.test(`server exit logs queued stdout and offers Retry ${scenario}`, t => {
      const cwd = testDirectory(t);
      const args = heldOpen ? ['--late-diagnostic', '--hold-output'] : ['--late-diagnostic'];
      const output = execFileSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 5000 });
      assert.equal(output, 'alert [Retry, Cancel]\n');
      assert.equal(readFileSync(join(cwd, 'late.log'), 'utf8'),
        'Loading…\n\nLast detail\nThe local server exited with status 7.\n');
    });

    for (const timing of ['before', 'after']) {
      await t.test(`Quit ${timing} exit handling logs queued stdout and replies once ${scenario}`, t => {
        const cwd = testDirectory(t);
        const args = ['--late-diagnostic', timing === 'before' ? '--quit' : '--quit-after-exit'];
        if (heldOpen) args.push('--hold-output');
        const output = execFileSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 5000 });
        assert.equal(output, 'quit replies 1\n');
        assert.equal(readFileSync(join(cwd, 'late.log'), 'utf8'), 'Loading…\n\nLast detail\n');
      });
    }
  }

  await t.test('startup timeout keeps late diagnostics without accepting late readiness', () => {
    const output = execFileSync(executable, ['--timeout-diagnostics'], { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
    assert.equal(output, 'alert [Retry, Cancel]\n');
    assert.equal(readFileSync(join(dir, 'timeout.log'), 'utf8'),
      'Loading…\nOPENGO_READY http://127.0.0.1:17472/\n\nClosing\nThe local server did not respond within 30 seconds.\n');
  });

  await t.test('Quit logs late readiness from a running child without opening the browser or offering Retry', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--quit-diagnostics'], { cwd, env, encoding: 'utf8', timeout: 5000 });
    assert.equal(output, '');
    assert.equal(readFileSync(join(cwd, 'quit.log'), 'utf8'),
      'Loading…\nOPENGO_READY http://127.0.0.1:17472/\n\nClosing\n');
  });

  await t.test('a failed server keeps its unterminated stdout diagnostic separate from stderr and the exit status', () => {
    const output = execFileSync(executable, ['--partial-diagnostic'], { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
    assert.equal(output, 'alert [Retry, Cancel]\n');
    assert.equal(readFileSync(join(dir, 'partial.log'), 'utf8'),
      'stderr detail\nLoading…\nThe local server exited with status 7.\n');
  });

  for (const size of [65536, 65537, 131072]) {
    for (const order of ['--stderr-first', '--stderr-last', '--interleaved']) {
      await t.test(`unterminated ${size}-byte stdout stays separate from stderr and exit status (${order})`, t => {
        const cwd = testDirectory(t);
        const output = execFileSync(executable, ['--partial-diagnostic', order, String(size)], {
          cwd, env, encoding: 'utf8', timeout: 5000,
        });
        assert.equal(output, 'alert [Retry, Cancel]\n');
        const lines = readFileSync(join(cwd, 'partial.log'), 'utf8').split('\n').filter(Boolean);
        assert.equal(lines.pop(), 'The local server exited with status 7.');
        assert.equal(lines.filter(line => line === 'stderr detail').length, 1);
        const sections = lines.filter(line => line !== 'stderr detail');
        assert.ok(sections.every(section => section.length <= 65536));
        assert.equal(sections.join(''), '0'.repeat(size) + (order === '--interleaved' ? 'tail' : ''));
      });
    }
  }

  await t.test('Open OpenGo shows startup and shutdown progress until it can open or restart the server', () => {
    const output = execFileSync(executable, ['--open-menu'], { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
    assert.deepEqual(output.trim().split('\n'), [
      'starting false Starting Local Server…',
      'timeout false Stopping Local Server…',
      'alert [Retry, Cancel]',
      'cancelled true Open OpenGo',
      'restarting false Starting Local Server…',
      'http://127.0.0.1:17472/',
      'ready true Open OpenGo',
      'exited false Stopping Local Server…',
    ]);
  });

  await t.test('a split CRLF diagnostic does not hide an LF or CRLF readiness line', t => {
    const cwd = testDirectory(t);
    for (const args of [['--ready-lines'], ['--ready-lines', '--crlf']]) {
      const output = execFileSync(executable, args, { cwd, env, encoding: 'utf8', timeout: 5000 });
      assert.equal(output, 'http://127.0.0.1:17472/\nclear clipboard\ncopy http://127.0.0.1:17472/\n');
      assert.equal(readFileSync(join(cwd, 'server.log'), 'utf8'), 'Starting…\n');
    }
  });

  await t.test('long diagnostics stay bounded without hiding readiness or opening a mid-line address', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--long-diagnostic'], { cwd, env, encoding: 'utf8', timeout: 5000 });
    const [peak, ...events] = output.trim().split('\n');
    assert.ok(Number(peak) <= 64 * 1024, `buffered ${peak} bytes`);
    assert.deepEqual(events, [
      'http://127.0.0.1:17472/',
      'alert [Copy Address, Cancel]',
      'clear clipboard',
      'copy http://127.0.0.1:17472/',
      'http://127.0.0.1:17473/',
    ]);
    const log = readFileSync(join(cwd, 'server.log'), 'utf8');
    const sections = log.split('\n').filter(Boolean);
    assert.deepEqual(sections, [
      ...Array(4).fill('x'.repeat(65536)),
      'OPENGO_READY http://127.0.0.1:17471/',
      'Setup finished',
      'z'.repeat(65534), '🙂 done',
      'y'.repeat(65536), 'y'.repeat(65536),
    ]);
  });

  await t.test('only a valid local server root opens the browser and enables Copy Address', () => {
    const output = execFileSync(executable, ['--ready-address'], {
      cwd: dir, env, encoding: 'utf8', timeout: 5000,
    });
    assert.deepEqual(output.trim().split('\n'), [
      'http://127.0.0.1:65535/',
      'clear clipboard',
      'copy http://127.0.0.1:65535/',
    ]);
  });

  function startupFixture(t, bundleName = '') {
    const cwd = join(testDirectory(t), bundleName);
    const helpers = join(cwd, 'Contents/Helpers');
    const resources = join(cwd, 'Contents/Resources');
    const server = join(resources, 'opengo/app/server');
    mkdirSync(helpers, { recursive: true });
    mkdirSync(server, { recursive: true });
    symlinkSync(process.execPath, join(helpers, 'node'));
    const launchFailure = (mode = '--server-script-failure', options = {}) => {
      const output = execFileSync(executable, [mode], {
        cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd, ...options }, encoding: 'utf8', timeout: 5000,
      });
      const [alert, message] = output.split('\n');
      assert.equal(alert, 'alert [Retry, Cancel]');
      const log = readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8');
      assert.ok(log.endsWith(message + '\n'), log);
      return message;
    };
    return { cwd, resources, server, launchFailure };
  }

  await t.test('a server that closes stdout before readiness gets a prompt Retry and can clean up', t => {
    const { cwd, resources, launchFailure } = startupFixture(t);
    writeFileSync(join(resources, 'desktop-server.cjs'), `
      const fs = require('node:fs');
      process.on('SIGTERM', () => {});
      process.stdin.once('end', () => console.error('cleanup complete'));
      process.stdin.resume();
      fs.writeSync(1, 'starting');
      fs.closeSync(1);
    `);
    const message = launchFailure('--closed-output');
    assert.match(message, /closed its output before it was ready/);
    const log = join(cwd, 'Library/Application Support/OpenGo Desktop/server.log');
    assert.equal(readFileSync(log, 'utf8'), 'cleanup complete\n\nstarting\n' + message + '\n');
  });

  await t.test('a port exhaustion exit just after stdout closes keeps its specific Retry message', t => {
    const { resources, launchFailure } = startupFixture(t);
    writeFileSync(join(resources, 'desktop-server.cjs'), `
      const { constants } = require('node:os');
      require('node:fs').closeSync(1);
      setTimeout(() => process.exit(constants.errno.EADDRINUSE), 50);
    `);
    assert.match(launchFailure('--ports-busy'), /All local ports OpenGo tried are in use/);
  });

  function portFixture(t) {
    const fixture = startupFixture(t);
    webFixture(fixture.resources);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(fixture.resources, 'desktop-server.cjs'));
    copyFileSync(new URL('./fixtures/port-server.cjs', import.meta.url), join(fixture.server, 'server.js'));
    return fixture;
  }

  await t.test('Retry explains a damaged Studio installation', t => {
    const { resources, launchFailure } = portFixture(t);
    rmSync(join(resources, 'opengo/app/web/js/board.mjs'));
    assert.match(launchFailure(), /Studio files.+Reinstall OpenGo/);
  });

  await t.test('Retry names the busy ports reported by the desktop bootstrap', t => {
    const { launchFailure } = portFixture(t);
    const message = launchFailure('--ports-busy', { OPENGO_DESKTOP_PORT: '17471', FREE_PORT: '17481' });
    assert.match(message, /ports 17471-17480 .*in use.*Retry/);
  });

  await t.test('Retry shows the exact busy ports near 65535 even without a writable log', t => {
    const { cwd } = portFixture(t);
    const support = join(cwd, 'Library/Application Support/OpenGo Desktop');
    for (const name of ['server.log', 'server-fallback.log']) mkdirSync(join(support, name), { recursive: true });
    for (const [port, expected] of [['65533', 'ports 65533-65535'], ['65535', 'port 65535']]) {
      const output = execFileSync(executable, ['--ports-busy'], {
        cwd, encoding: 'utf8', timeout: 5000,
        env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd, FREE_PORT: '65536', OPENGO_DESKTOP_PORT: port },
      });
      assert.ok(output.startsWith('alert [Retry, Cancel]\n'), output);
      assert.ok(output.includes(expected + ' on 127.0.0.1'), output);
      assert.doesNotMatch(output, /log|65536|65535-65535/);
    }
  });

  await t.test('malformed port ranges stay in the log and leave Retry advice generic', t => {
    const { cwd, resources, launchFailure } = startupFixture(t);
    const lines = ['OPENGO_PORTS_BUSY 0 9', 'OPENGO_PORTS_BUSY 80 79', 'OPENGO_PORTS_BUSY 65535 65536'];
    writeFileSync(join(resources, 'desktop-server.cjs'), `
      require('node:fs').writeSync(1, ${JSON.stringify(lines.join('\n') + '\n')});
      process.exit(require('node:os').constants.errno.EADDRINUSE);
    `);
    assert.match(launchFailure('--ports-busy'), /All local ports OpenGo tried are in use/);
    const log = readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8');
    assert.ok(log.includes(lines.join('\n')), log);
  });

  await t.test('closing stdout after readiness leaves the server running until it exits', t => {
    const { cwd, resources } = startupFixture(t);
    writeFileSync(join(resources, 'desktop-server.cjs'), `
      const fs = require('node:fs');
      fs.writeSync(1, 'OPENGO_READY http://127.0.0.1:17472/\\n');
      fs.closeSync(1);
      setTimeout(() => process.exit(0), 750);
    `);
    const output = execFileSync(executable, ['--closed-output'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(output, 'http://127.0.0.1:17472/\nalert [Retry, Cancel]\nThe local server exited with status 0.\n');
  });

  await t.test('a timed-out server that ignores SIGTERM can clean up on stdin EOF before Retry', t => {
    const { cwd, resources } = startupFixture(t);
    writeFileSync(join(resources, 'desktop-server.cjs'), `
      process.on('SIGTERM', () => {});
      process.stdin.once('end', () => console.error('cleanup complete'));
      process.stdin.resume();
      process.stdout.write('starting');
    `);
    const output = execFileSync(executable, ['--timeout-shutdown'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 12000,
    });
    assert.equal(output, 'alert [Retry, Cancel]\nexit 0\n');
    const log = join(cwd, 'Library/Application Support/OpenGo Desktop/server.log');
    assert.equal(readFileSync(log, 'utf8'),
      'cleanup complete\n\nstarting\nThe local server did not respond within 30 seconds.\n');
  });

  await t.test('Retry identifies an empty bootstrap even though Node exits successfully', t => {
    const { resources, launchFailure } = startupFixture(t);
    const bootstrap = join(resources, 'desktop-server.cjs');
    writeFileSync(bootstrap, '');
    assert.match(launchFailure('--closed-output'), /status 0\..+desktop-server\.cjs is empty\..+Reinstall OpenGo/);
    // A nonempty script can exit normally without ever loading server.js.
    writeFileSync(bootstrap, 'process.exit(0);');
    assert.equal(launchFailure('--closed-output'), 'The local server exited with status 0.');
  });

  await t.test('Retry identifies an empty server module loaded by the desktop bootstrap', t => {
    const { resources, server, launchFailure } = startupFixture(t);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    writeFileSync(join(server, 'server.js'), '');
    assert.match(launchFailure(), /status 1\..+server\.js is empty\..+Reinstall OpenGo/);
  });

  await t.test('Retry identifies a truncated server script that cannot parse', t => {
    const { cwd, resources, server, launchFailure } = startupFixture(t);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    const entry = join(server, 'server.js');
    writeFileSync(entry, 'exports.createServer = () => {');
    assert.match(launchFailure(), /status 1\..+server\.js.+incomplete or incompatible.+Reinstall OpenGo/);
    const log = readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8');
    assert.match(log, /SyntaxError: Unexpected end of input/);

    // Valid code can also raise SyntaxError while loading data.
    writeFileSync(entry, "JSON.parse('{');");
    assert.equal(launchFailure(), 'The local server exited with status 1.');
  });

  await t.test('Retry identifies a syntax error in a bundled server dependency', t => {
    const { cwd, resources, server, launchFailure } = startupFixture(t);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    const entry = join(server, 'server.js');
    mkdirSync(join(server, 'lib'));
    const helper = join(server, 'lib/helper.js');
    writeFileSync(entry, "require('./lib/helper');");
    writeFileSync(helper, 'exports.start = () => {');
    const message = launchFailure();
    assert.match(message, /status 1\..+bundled server.+incomplete or incompatible.+Reinstall OpenGo/);
    assert.doesNotMatch(message, /server\.js/);
    const log = readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8');
    assert.match(log, /helper\.js:\d+/);
    assert.match(log, /SyntaxError: Unexpected end of input/);

    // Neither malformed runtime data nor a script outside the server directory warrants reinstalling.
    writeFileSync(helper, "JSON.parse('{');");
    assert.equal(launchFailure(), 'The local server exited with status 1.');
    writeFileSync(join(server, '../server-other.js'), 'exports.start = () => {');
    writeFileSync(entry, "require('../server-other');");
    assert.equal(launchFailure(), 'The local server exited with status 1.');
  });

  await t.test('Retry distinguishes damaged server files even with line breaks in the app path', t => {
    const { resources, server, launchFailure } = startupFixture(t, 'Local\nOpenGo\u2028Test.app');
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    const entry = join(server, 'server.js');
    writeFileSync(entry, 'exports.createServer = () => {');
    assert.match(launchFailure(), /server\.js.+incomplete or incompatible.+Reinstall OpenGo/);

    writeFileSync(entry, "require('./helper.cjs');");
    writeFileSync(join(server, 'helper.cjs'), 'exports.start = () => {');
    assert.match(launchFailure(), /file required by the bundled server.+Reinstall OpenGo/);
  });

  await t.test('Retry identifies a nonempty server module missing its startup function', t => {
    const { cwd, resources, server, launchFailure } = startupFixture(t);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    const entry = join(server, 'server.js');
    // A truncated file may still parse but never reach its export.
    writeFileSync(entry, 'function createServer() {}');
    assert.match(launchFailure(), /status 1\..+server\.js.+incomplete or incompatible.+Reinstall OpenGo/);
    const log = readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8');
    assert.match(log, /TypeError: .*createServer/);

    // A failure inside a valid startup function shouldn't trigger reinstall advice.
    writeFileSync(entry, "exports.createServer = () => { throw new TypeError('startup failed'); };");
    assert.equal(launchFailure(), 'The local server exited with status 1.');
  });

  await t.test('Retry identifies an incomplete createServer result before opening the browser', t => {
    const { launchFailure } = portFixture(t);
    const message = launchFailure('--server-script-failure', { MISSING_APP_METHOD: 'startEngine' });
    assert.match(message, /status 1\..+server\.js.+incomplete or incompatible.+Reinstall OpenGo/);
  });

  await t.test('Retry explains a missing dependency while loading the bundled server', t => {
    const { cwd, resources, server, launchFailure } = startupFixture(t);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    const entry = join(server, 'server.js');
    writeFileSync(entry, "require('./missing-module');");
    assert.match(launchFailure(), /status 1\..+find a file required by its bundled server.+Reinstall OpenGo/);
    const log = readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8');
    assert.match(log, /Cannot find module '\.\/missing-module'/);

    // A runtime failure after loading the bundle is not evidence of a missing app file.
    writeFileSync(entry, "exports.createServer = () => require('./missing-module');");
    assert.equal(launchFailure(), 'The local server exited with status 1.');
  });

  await t.test('Retry identifies a missing server dependency even without a log', t => {
    const { cwd, resources, server } = startupFixture(t);
    const support = join(cwd, 'Library/Application Support/OpenGo Desktop');
    for (const name of ['server.log', 'server-fallback.log']) mkdirSync(join(support, name), { recursive: true });
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    writeFileSync(join(server, 'server.js'), "require('./missing-module');");
    const output = execFileSync(executable, ['--server-script-failure'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    assert.match(output, /^alert \[Retry, Cancel\]\n.+bundled server.+Reinstall OpenGo/);
    assert.doesNotMatch(output, /Log:|missing-module/);
  });

  await t.test('the launcher distinguishes unavailable server scripts from other status 1 exits', t => {
    const { resources, server, launchFailure } = startupFixture(t);
    assert.match(launchFailure(), /status 1\..+desktop-server\.cjs.+Reinstall OpenGo/);
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    assert.match(launchFailure(), /server\.js.+Reinstall OpenGo/);
    const modulePath = join(server, 'server.js');
    mkdirSync(modulePath);
    assert.match(launchFailure(), /server\.js.+Reinstall OpenGo/);
    rmSync(modulePath, { recursive: true });
    writeFileSync(modulePath, 'process.exit(1);');
    assert.equal(launchFailure(), 'The local server exited with status 1.');
  });

  await t.test('the launcher explains a denied listener in the Retry alert and log', t => {
    const { launchFailure } = portFixture(t);
    const message = launchFailure('--listen-denied', {
      OPENGO_DESKTOP_PORT: '17471', FREE_PORT: '17472', BIND_ERROR: 'EPERM', ERROR_SYSCALL: 'listen',
    });
    assert.match(message, /permission to listen on 127\.0\.0\.1.*Retry/);
  });

  await t.test('Retry explains when the loopback address is unavailable', t => {
    const { launchFailure } = portFixture(t);
    const message = launchFailure('--loopback-unavailable', {
      OPENGO_DESKTOP_PORT: '17471', FREE_PORT: '17472', BIND_ERROR: 'EADDRNOTAVAIL', ERROR_SYSCALL: 'listen',
    });
    assert.match(message, /127\.0\.0\.1 is unavailable.*loopback.*Retry/);
  });

  await t.test('Retry identifies an unwritable data folder even when no log can be created', t => {
    const { cwd, resources, server, launchFailure } = startupFixture(t);
    const folder = join(cwd, 'Library/Application Support/OpenGo Desktop');
    mkdirSync(folder, { recursive: true });
    copyFileSync(new URL('../src/desktop-server.cjs', import.meta.url), join(resources, 'desktop-server.cjs'));
    writeFileSync(join(server, 'server.js'), `
      exports.createServer = () => {
        require('node:fs').writeFileSync('startup-check', 'ok');
        process.exit(0);
      };
    `);
    chmodSync(folder, 0o555);
    try {
      const output = execFileSync(executable, ['--server-script-failure'], {
        cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
      });
      assert.match(output, /^alert \[Retry, Cancel\]\n.+status 1\..+write.+data folder.+permission.+Retry/);
      assert.ok(output.endsWith('\n\n' + folder + '\n'), output);
    } finally {
      chmodSync(folder, 0o755);
    }
    assert.equal(launchFailure('--closed-output'), 'The local server exited with status 0.');
    assert.equal(readFileSync(join(folder, 'startup-check'), 'utf8'), 'ok');
  });

  await t.test('Retry explains denied data folder creation and succeeds once Application Support is writable', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--blocked-data-folder', '--read-only-parent'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    const folder = join(cwd, 'Library/Application Support/OpenGo Desktop');
    assert.match(output, /^alert \[Retry, Cancel\]\n.+create its data folder.+permission.+Application Support.+Retry/);
    assert.ok(output.endsWith(folder + '\nretried\n'), output);
    assert.equal(readFileSync(join(folder, 'server.log'), 'utf8'), '');
  });

  await t.test('Retry identifies a data folder the server cannot enter and succeeds after access is restored', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--blocked-data-folder', '--no-search'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    const folder = join(cwd, 'Library/Application Support/OpenGo Desktop');
    assert.match(output, /^alert \[Retry, Cancel\]\n.+enter its data folder.+permission to open.+Retry/);
    assert.ok(output.endsWith(folder + '\nretried\n'), output);
    assert.equal(readFileSync(join(folder, 'server.log'), 'utf8'), '');
  });

  await t.test('Retry identifies a file blocking the data folder and succeeds after the user moves it', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--blocked-data-folder'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    const folder = join(cwd, 'Library/Application Support/OpenGo Desktop');
    assert.match(output, /^alert \[Retry, Cancel\]\n.+data folder.+Move or rename/);
    assert.ok(output.endsWith(folder + '\nretried\n'), output);
    assert.equal(readFileSync(join(cwd, 'saved'), 'utf8'), 'keep me');
    assert.equal(readFileSync(join(folder, 'server.log'), 'utf8'), '');
  });

  await t.test('Retry explains an unavailable linked data folder and uses it once reconnected', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--blocked-data-folder', '--linked-folder'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    const folder = join(cwd, 'Library/Application Support/OpenGo Desktop');
    assert.match(output, /^alert \[Retry, Cancel\]\n.+data folder.+symbolic link.+Reconnect.+Retry/);
    assert.ok(output.endsWith(folder + '\nretried\n'), output);
    assert.equal(readlinkSync(folder), join(cwd, 'external'));
    assert.equal(readFileSync(join(cwd, 'external/server.log'), 'utf8'), '');
  });

  await t.test('Retry explains a missing or non-executable bundled helper and starts it once repaired', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--retry-launch'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    const [, missing, , blocked] = output.split('\n');
    assert.equal(output, `alert [Retry, Cancel]\n${missing}\nalert [Retry, Cancel]\n${blocked}\nretried\n`);
    for (const message of [missing, blocked]) {
      assert.match(message, /^The local server could not start\. .+ OpenGo’s bundled Node\.js.+Reinstall OpenGo/);
    }
    const log = join(cwd, 'Library/Application Support/OpenGo Desktop/server.log');
    assert.equal(readFileSync(log, 'utf8'),
      [missing + '\n', blocked + '\n', ''].join('\n--- Restarting local server ---\n'));
  });

  function checkHelperReplacement(t, createHelper) {
    const cwd = testDirectory(t);
    const helpers = join(cwd, 'Contents/Helpers');
    mkdirSync(helpers, { recursive: true });
    createHelper(join(helpers, 'node'));
    const output = execFileSync(executable, ['--retry-launch'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    const [, message] = output.split('\n');
    assert.equal(output, `alert [Retry, Cancel]\n${message}\nretried\n`);
    assert.match(message, /^The local server could not start\. .+ OpenGo’s bundled Node\.js.+Reinstall OpenGo/);
    const log = join(cwd, 'Library/Application Support/OpenGo Desktop/server.log');
    assert.equal(readFileSync(log, 'utf8'), message + '\n\n--- Restarting local server ---\n');
  }

  await t.test('Retry explains a damaged executable helper and starts its replacement', t => {
    // A truncated helper can still have execute permission.
    checkHelperReplacement(t, helper => writeFileSync(helper, '', { mode: 0o755 }));
  });

  await t.test('Retry identifies a directory in place of the Node helper and starts its replacement', t => {
    checkHelperReplacement(t, helper => mkdirSync(helper, { mode: 0o755 }));
  });

  await t.test('Finder and alerts ignore a replacement file at the current log path', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--replaced-log'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(output, 'enabled false, selections 0\nalert []\nServer stopped\n');
    assert.equal(readFileSync(join(cwd, 'replacement'), 'utf8'), 'unrelated');
    assert.equal(readFileSync(join(cwd, 'server.log'), 'utf8'), 'server detail');
  });

  for (const existing of [false, true]) {
    await t.test(`Retry preserves a replacement primary and a ${existing ? 'replaced' : 'new'} unused fallback`, t => {
      const cwd = testDirectory(t);
      if (existing) writeFileSync(join(cwd, 'server-fallback.log'), 'previous session');
      const output = execFileSync(executable, ['--replaced-log-retry', '--new-fallback'], {
        cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
      });
      assert.equal(readFileSync(join(cwd, 'server-fallback.log'), 'utf8'), 'unrelated fallback');
      assert.equal(readFileSync(join(cwd, 'server.log'), 'utf8'), 'unrelated');
      assert.equal(readFileSync(join(cwd, 'saved'), 'utf8'), 'first failure');
      if (existing) assert.equal(readFileSync(join(cwd, 'old-fallback'), 'utf8'), 'previous session');
      assert.equal(output, 'no log\n');
    });
  }

  await t.test('Retry leaves a replacement log untouched and can recreate a missing fallback', t => {
    const cwd = testDirectory(t);
    writeFileSync(join(cwd, 'server-fallback.log'), 'previous session');
    execFileSync(executable, ['--replaced-log-retry'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, timeout: 5000,
    });
    assert.equal(readFileSync(join(cwd, 'server.log'), 'utf8'), 'unrelated');
    assert.equal(readFileSync(join(cwd, 'saved'), 'utf8'), 'first failure');
    assert.equal(readFileSync(join(cwd, 'replacement'), 'utf8'), 'also unrelated');
    assert.equal(readFileSync(join(cwd, 'fresh'), 'utf8'), 'fourth failure');
    assert.equal(readFileSync(join(cwd, 'server-fallback.log'), 'utf8'),
      'second failure\n--- Restarting local server ---\nfifth failure');
  });

  await t.test('Retry preserves diagnostics when the primary log moves to the fallback path', t => {
    const cwd = testDirectory(t);
    execFileSync(executable, ['--replaced-log-retry', '--move-to-fallback'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, timeout: 5000,
    });
    assert.equal(readFileSync(join(cwd, 'server.log'), 'utf8'), 'unrelated');
    assert.equal(readFileSync(join(cwd, 'server-fallback.log'), 'utf8'),
      'first failure\n--- Restarting local server ---\nsecond failure');
  });

  await t.test('Dock reopen cannot stack browser alerts or block a replacement server', () => {
    const original = 'http://127.0.0.1:17472/';
    const replacement = 'http://127.0.0.1:17473/';
    for (const replace of [false, true]) {
      const args = ['--reopen-during-browser-alert'];
      if (replace) args.push('--replace-server');
      const output = execFileSync(executable, args, { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
      assert.deepEqual(output.trim().split('\n'), [
        original,
        'alert [Copy Address, Cancel]',
        'during alert open false copy true',
        ...(replace ? [replacement] : ['clear clipboard', 'copy ' + original]),
        'after alert open true',
        replace ? replacement : original,
      ]);
    }
  });

  for (const failure of ['missing helper', 'server exit']) {
    await t.test(`Dock reopen waits for the Retry decision after ${failure}`, t => {
      const { cwd, resources } = startupFixture(t);
      if (failure === 'missing helper') rmSync(join(cwd, 'Contents/Helpers/node'));
      else writeFileSync(join(resources, 'desktop-server.cjs'), 'process.exit(7);');
      const output = execFileSync(executable, ['--reopen-during-retry'], {
        cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
      });
      assert.deepEqual(output.trim().split('\n'), [
        'alert [Retry, Cancel]',
        'during alert false',
        'started during alert false',
        'after cancel true',
        'alert [Retry, Cancel]',
      ]);
    });

    await t.test(`another launcher preserves the log between Cancel and reopen after ${failure}`, t => {
      const { cwd, resources } = startupFixture(t);
      if (failure === 'missing helper') rmSync(join(cwd, 'Contents/Helpers/node'));
      else writeFileSync(join(resources, 'desktop-server.cjs'), "console.error('server detail'); process.exit(7);");
      const output = execFileSync(executable, ['--idle-log'], {
        cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
      });
      assert.equal(output, 'alert [Retry, Cancel]\nserver.log\nserver-fallback.log\nalert [Retry, Cancel]\nserver.log\n');
      const folder = join(cwd, 'Library/Application Support/OpenGo Desktop');
      assert.equal(readFileSync(join(folder, 'server-fallback.log'), 'utf8'), 'other server\n');
      const attempts = readFileSync(join(folder, 'server.log'), 'utf8').split('\n--- Restarting local server ---\n');
      assert.equal(attempts.length, 2);
      for (const attempt of attempts) {
        if (failure === 'missing helper') assert.match(attempt, /bundled Node\.js helper/);
        else assert.equal(attempt, 'server detail\n\nThe local server exited with status 7.\n');
      }
    });
  }

  await t.test('reopen leaves a log hard-linked after Cancel untouched', t => {
    const { cwd, resources } = startupFixture(t);
    writeFileSync(join(resources, 'desktop-server.cjs'), 'process.exit(7);');
    const output = execFileSync(executable, ['--idle-log', '--link-idle-log'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(output, 'alert [Retry, Cancel]\nserver.log\nalert [Retry, Cancel]\nserver-fallback.log\n');
    const detail = '\nThe local server exited with status 7.\n';
    assert.equal(readFileSync(join(cwd, 'snapshot'), 'utf8'), detail);
    assert.equal(readFileSync(join(cwd, 'Library/Application Support/OpenGo Desktop/server-fallback.log'), 'utf8'), detail);
  });

  await t.test('concurrent launchers leave active logs intact and retry without blocking', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--concurrent-logs'], {
      cwd, env, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(readFileSync(join(cwd, 'server.log'), 'utf8'), 'first server\nstill running\n');
    assert.equal(output, 'server.log\nserver-fallback.log\nno log\n');
    assert.equal(readFileSync(join(cwd, 'server-fallback.log'), 'utf8'),
      'second server\n\n--- Restarting local server ---\nsecond retry\n');
  });

  await t.test('launch and retry never truncate or append to hard-linked files', t => {
    const cwd = testDirectory(t);
    execFileSync(executable, ['--linked-logs'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, timeout: 5000,
    });
    assert.equal(readFileSync(join(cwd, 'saved'), 'utf8'), 'keep me');
    assert.equal(readFileSync(join(cwd, 'server-fallback.log'), 'utf8'), 'first failure');
    assert.equal(readFileSync(join(cwd, 'snapshot'), 'utf8'), 'first failure');
  });

  await t.test('launch survives blocked logs and preserves failures when logging resumes', t => {
    const cwd = testDirectory(t);
    const output = execFileSync(executable, ['--blocked-log'], {
      cwd, env: { ...env, TMPDIR: cwd, HOME: cwd, CFFIXED_USER_HOME: cwd }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(output, 'alert [Retry, Cancel]\n'.repeat(6));
    const attempt = 'started\n\nThe local server exited with status 7.\n';
    for (const [name, count] of [['server.log', 3], ['server-fallback.log', 2]]) {
      const log = join(cwd, 'Library/Application Support/OpenGo Desktop', name);
      assert.equal(readFileSync(log, 'utf8'), Array(count).fill(attempt).join('\n--- Restarting local server ---\n'));
    }
  });

  const output = execFileSync(executable, { cwd: dir, env, encoding: 'utf8', timeout: 5000 });
  const [aboutAction, launchAlert, launchError, ...events] = output.trim().split('\n');
  assert.equal(aboutAction, 'orderFrontStandardAboutPanel:');
  assert.equal(launchAlert, 'alert [Retry, Cancel]');
  assert.match(launchError, /^The local server could not start\. .+/);
  assert.equal(readFileSync(join(dir, 'Library/Application Support/OpenGo Desktop/server.log'), 'utf8'),
    launchError + '\n');
  const exit = 'The local server exited with status 15.';
  const signal = 'The local server was stopped by signal 15.';
  assert.deepEqual(events, [
    'alert [Retry, Cancel]', exit,
    'alert [Retry, Cancel]', signal,
    'alert [Retry, Cancel]', // Cancel after port exhaustion.
    'alert [Retry, Cancel]', // Cancel the timeout.
    'http://127.0.0.1:17472/',
    'reopen',
    'http://127.0.0.1:17472/',
    'clear clipboard', // Copy Address from the menu while browser opens work.
    'copy http://127.0.0.1:17472/',
    'http://127.0.0.1:17472/',
    'alert [Copy Address, Cancel]', // Cancel keeps the clipboard intact.
    'http://127.0.0.1:17472/',
    'alert [Copy Address, Cancel]',
    'clear clipboard',
    'copy http://127.0.0.1:17472/',
    'quitting',
    'exited',
    'alert [Retry, Cancel]', // Retry after an unexpected exit.
    'retry',
    'alert []', // Missing resources on retry must not cause recursive retries.
  ]);
  assert.equal(readFileSync(join(dir, 'exit.log'), 'utf8').trim(), 'child detail\n' + exit);
  assert.equal(readFileSync(join(dir, 'signal.log'), 'utf8').trim(), signal);
  assert.equal(readFileSync(join(dir, 'quit.log'), 'utf8'), '');
  assert.equal(readFileSync(join(dir, 'server.log'), 'utf8'),
    ['first failure', 'second failure', 'server ready'].join('\n--- Restarting local server ---\n'));
});

test('invalid port overrides warn and recover using the normal fallback range', t => {
  for (const value of ['invalid-port', '-1', '123.5', '65536', '   ']) {
    const child = launch(t, { OPENGO_DESKTOP_PORT: value, FREE_PORT: '17472' });
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stderr, /OPENGO_DESKTOP_PORT.*17471/);
    assert.ok(!child.stderr.includes(value));
    assert.deepEqual(child.stdout.trim().split('\n'), [
      'bind 127.0.0.1 17471', 'bind 127.0.0.1 17472',
      'OPENGO_READY http://127.0.0.1:17472/', 'engine', 'setup',
    ]);
  }
});

test('an explicit zero still requests an OS-assigned port', t => {
  const child = launch(t, { OPENGO_DESKTOP_PORT: '0' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  assert.match(child.stdout, /^bind 127\.0\.0\.1 0\n/);
});

test('an incomplete server fails before binding or announcing readiness', t => {
  for (const [key, methods] of [
    ['MISSING_APP_METHOD', ['startEngine', 'startSetup', 'close']],
    ['MISSING_SERVER_METHOD', ['on', 'listen', 'address']],
  ]) {
    for (const method of methods) {
      const child = launch(t, { [key]: method, FREE_PORT: '17472' });
      assert.equal(child.status, 1, child.stderr);
      assert.equal(child.stdout, 'OPENGO_INVALID_SERVER_MODULE\n', method);
      assert.match(child.stderr, new RegExp('TypeError: .*' + method));
    }
  }
});

test('the last fallback port announces readiness and starts setup once', t => {
  const child = launch(t, { FREE_PORT: '17480' });
  assert.equal(child.status, 0, child.stderr);
  assert.deepEqual(child.stdout.trim().split('\n'), [
    ...Array.from({ length: 10 }, (_, i) => 'bind 127.0.0.1 ' + (17471 + i)),
    'OPENGO_READY http://127.0.0.1:17480/', 'engine', 'setup',
  ]);
});

test('server errors after readiness run cleanup without rebinding or reporting a startup collision', t => {
  for (const code of ['EMFILE', 'EADDRINUSE']) {
    const child = launch(t, { RUNTIME_ERROR: code });
    assert.equal(child.status, 1, child.stderr);
    assert.deepEqual(child.stdout.trim().split(/\r?\n/), [
      'bind 127.0.0.1 17471', 'OPENGO_READY http://127.0.0.1:17471/', 'engine', 'setup', 'closing',
    ]);
    assert.match(child.stderr, new RegExp('local server failed.*' + code));
  }
});

test('a failed or abruptly closed launcher pipe still cleans up the local server once', t => {
  for (const mode of ['error', 'close']) {
    const child = launch(t, { LOST_STDIN: mode });
    assert.deepEqual(child.stdout.trim().split(/\r?\n/), [
      'bind 127.0.0.1 17471', 'OPENGO_READY http://127.0.0.1:17471/', 'engine', 'setup', 'closing',
    ]);
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, /launcher pipe/i);
    if (mode === 'error') assert.match(child.stderr, /lifetime read failed/);
    assert.doesNotMatch(child.stderr, /unhandled.+error/i);
  }
});

test('losing the readiness pipe before a fallback bind skips KataGo startup', async t => {
  const child = spawn(process.execPath, ['desktop-server.cjs'], serverOptions(t, {
    FREE_PORT: '17472', BIND_ON_STDIN: 'data',
  }));
  const closed = once(child, 'close');
  let trace = '';
  child.stderr.on('data', data => { trace += data; });
  // Release the pending bind only after the launcher has closed its read end.
  child.stdout.destroy();
  child.stdin.end('bind');
  assert.deepEqual(await closed, [0, null], trace);
  assert.equal(trace, 'bind 127.0.0.1 17471\nbind 127.0.0.1 17472\nclosing\n');
});

test('a bind completing during shutdown neither announces readiness nor starts KataGo', t => {
  // The launcher lifetime handler runs first on EOF, then the pending bind completes.
  const child = launch(t, { BIND_ON_STDIN: 'end' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, '');
  assert.equal(child.stderr, 'bind 127.0.0.1 17471\nclosing\n');
});

test('the server exits if cleanup stalls after the launcher disappears', t => {
  // spawnSync closes stdin, just as the launcher disappearing would.
  const child = launch(t, { STALL_CLOSE: '1' }, startupTimeout + 12000);
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stdout, /^closing$/m);
  assert.match(child.stderr, /shutdown timed out after 8 seconds/i);
  const elapsed = Number(/^cleanup took (\d+) ms$/m.exec(child.stderr)?.[1]);
  assert.ok(elapsed >= 7500 && elapsed < 12000, child.stderr);
});

test('losing the last active handle during cleanup cannot report a clean exit', t => {
  const child = launch(t, { STALL_CLOSE: 'idle' });
  assert.match(child.stdout, /^closing$/m);
  assert.equal(child.status, 1, child.stderr);
  assert.match(child.stderr, /shutdown did not complete/i);
});

test('exhaustion reports the attempted range to the log and signals the launcher', t => {
  const child = launch(t, { FREE_PORT: '17481' });
  assert.equal(child.status, constants.errno.EADDRINUSE, child.stderr);
  assert.match(child.stderr, /17471-17480/);
  assert.doesNotMatch(child.stdout, /OPENGO_READY|engine|setup|17481/);
});

test('a collision on port 65535 never attempts an invalid port', t => {
  const child = launch(t, { OPENGO_DESKTOP_PORT: '65535', FREE_PORT: '65536' });
  assert.equal(child.status, constants.errno.EADDRINUSE, child.stderr);
  assert.match(child.stderr, /65535/);
  assert.equal(child.stdout, 'bind 127.0.0.1 65535\nOPENGO_PORTS_BUSY 65535 65535\n');
});

test('listen permission errors signal the launcher without retrying or losing the original error', t => {
  for (const code of ['EPERM', 'EACCES']) {
    const child = launch(t, { FREE_PORT: '17481', BIND_ERROR: code, ERROR_SYSCALL: 'listen' });
    assert.equal(child.status, constants.errno.EACCES, child.stderr);
    assert.match(child.stderr, new RegExp(code));
    assert.equal(child.stdout, 'bind 127.0.0.1 17471\nOPENGO_LISTEN_DENIED\n');
  }
});

test('an unavailable listen address signals the launcher without trying more ports', t => {
  const env = { FREE_PORT: '17481', BIND_ERROR: 'EADDRNOTAVAIL' };
  const child = launch(t, { ...env, ERROR_SYSCALL: 'listen' });
  assert.equal(child.status, constants.errno.EADDRNOTAVAIL, child.stderr);
  assert.match(child.stderr, /EADDRNOTAVAIL/);
  assert.equal(child.stdout, 'bind 127.0.0.1 17471\nOPENGO_LOOPBACK_UNAVAILABLE\n');
  assert.equal(launch(t, { ...env, ERROR_SYSCALL: 'connect' }).status, 1);
});

test('other bind errors fail immediately without reporting a port conflict', t => {
  const child = launch(t, { FREE_PORT: '17481', BIND_ERROR: 'EACCES' });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /EACCES/);
  assert.equal(child.stdout, 'bind 127.0.0.1 17471\n');
});
