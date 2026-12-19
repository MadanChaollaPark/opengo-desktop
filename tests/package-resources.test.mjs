import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { files, verifyApp, verifySupportFiles, verifyWindowsExecutable, verifyWindowsRuntime } from './package-resources.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'OpenGo verification '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const dir = join(root, 'package');
  const app = join(source, 'app');
  const manifest = join(dir, 'web.sha256');
  const entries = [];
  for (const name of ['server/server.js', 'web/css/studio.css', 'web/js/studio.mjs', 'web/js/imported.mjs', 'web/index.html']) {
    const content = name + ' 한글\n';
    const path = join(app, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    if (name.startsWith('web/')) {
      const hash = createHash('sha256').update(content).digest('hex');
      entries.push(hash + '  ' + name.slice(4));
    }
  }
  const paths = files(app);
  const packaged = join(dir, 'opengo/app');
  cpSync(app, packaged, { recursive: true });
  const save = lines => writeFileSync(manifest, lines.join('\r\n') + '\r\n');
  return { entries, save, packaged, verify: () => verifyApp(dir, { source, paths }) };
}

test('package checks require the right sample, instructions and platform-specific notices', t => {
  const repo = mkdtempSync(join(tmpdir(), 'OpenGo support files '));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  function put(file, text) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  for (const platform of ['windows', 'mac']) {
    const root = join(repo, platform);
    const windows = platform === 'windows';
    const resources = join(root, windows ? 'resources' : 'Contents/Resources');
    const docs = windows ? [['tests/sample.sgf', 'sample.sgf'], ['src/Windows.txt', 'README.txt']]
      : [['src/Info.plist', 'Contents/Info.plist']];
    for (const [original, copy] of docs) {
      put(join(repo, original), original + '\r\n');
      put(join(root, copy), original + '\n');
    }
    if (!windows) put(join(resources, 'OpenGo.icns'), 'icon');
    if (windows) {
      put(join(root, 'OpenGo.exe'), 'launcher');
      mkdirSync(join(root, 'runtime'));
      mkdirSync(join(resources, 'opengo'), { recursive: true });
      for (const name of ['desktop-server.cjs', 'model.bin.gz', 'upstream.commit', 'web.sha256']) {
        put(join(resources, name), name);
      }
    }
    const licenses = join(resources, 'Licenses');
    for (const file of ['Network-License.txt', 'ThirdParty.txt']) {
      put(join(repo, 'src', file), file);
      put(join(licenses, file), file);
    }
    const extra = windows ? ['CLBlast', 'KataGo-README']
      : ['Abseil', 'Protobuf', 'UTF8-Range', 'KataGoCoreML', 'KataGoCoreML-Notice'];
    for (const name of ['Eigen-BSD', 'Eigen-MPL2', 'Filesystem', 'Half', 'JSON', 'KataGo',
      'Node.js', 'SHA2', 'TCLAP', ...extra]) put(join(licenses, name + '.txt'), name);
    const verify = () => verifySupportFiles(repo, root, platform);
    verify();
    if (windows) {
      for (const name of ['previous-build.txt', 'resources/unused.tmp', 'resources/Licenses/old-notice.txt']) {
        const path = join(root, name);
        put(path, 'stale');
        assert.throws(verify, /Unexpected/, name);
        rmSync(path);
      }
      verify();
    }
    const notice = join(licenses, extra[0] + '.txt');
    put(notice, '  \n');
    assert.throws(verify, /Empty bundled notice/);
    put(notice, extra[0]);
    put(join(licenses, 'ThirdParty.txt'), 'stale');
    assert.throws(verify, /ThirdParty/);
    put(join(licenses, 'ThirdParty.txt'), 'ThirdParty.txt');
    for (const [original, copy] of docs) {
      const file = join(root, copy);
      put(file, 'outdated');
      assert.throws(verify, /Outdated/);
      rmSync(file);
      assert.throws(verify, /ENOENT/);
      put(file, original + '\n');
    }
    verify();
  }
});

test('a launcher must contain its declared sections and a backed executable entry point', t => {
  const root = mkdtempSync(join(tmpdir(), 'OpenGo launcher '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'OpenGo.exe');
  const image = Buffer.alloc(1024);
  const pe = 80;
  const optional = pe + 24;
  const section = optional + 240;
  image.write('MZ');
  image.writeUInt32LE(pe, 60);
  image.writeUInt32LE(0x4550, pe);
  image.writeUInt16LE(0x8664, pe + 4);
  image.writeUInt16LE(1, pe + 6);
  image.writeUInt16LE(240, pe + 20);
  image.writeUInt16LE(0x20b, optional);
  image.writeUInt32LE(4096, optional + 16);
  image.writeUInt32LE(512, optional + 60);
  image.writeUInt16LE(2, optional + 68);
  image.writeUInt32LE(512, section + 8);
  image.writeUInt32LE(4096, section + 12);
  image.writeUInt32LE(512, section + 16);
  image.writeUInt32LE(512, section + 20);
  image.writeUInt32LE(0x60000020, section + 36);
  const check = (size = image.length) => {
    writeFileSync(file, image.subarray(0, size));
    verifyWindowsExecutable(file, 2);
  };
  check();
  for (const size of [0, pe, section, 512, image.length - 1]) {
    assert.throws(() => check(size), /OpenGo.exe.*truncated/);
  }
  image.writeUInt32LE(0x40000040, section + 36);
  assert.throws(() => check(), /entry point/);
  image.writeUInt32LE(0x60000020, section + 36);
  image.writeUInt32LE(4608, optional + 16);
  assert.throws(() => check(), /entry point/);
  image.writeUInt32LE(4352, optional + 16);
  image.writeUInt32LE(256, section + 8);
  assert.throws(() => check(), /entry point/);
});

test('Windows runtime checks detect changed bytes, missing DLLs and unexpected files', t => {
  const runtime = mkdtempSync(join(tmpdir(), 'OpenGo runtime '));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const names = ['node.exe', 'eigen/katago.exe', 'opencl/msvcp140_atomic_wait.dll'];
  const manifest = names.map(name => {
    const file = join(runtime, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, name);
    return createHash('sha256').update(name).digest('hex') + '  ' + name;
  }).join('\n') + '\n';
  const verify = () => verifyWindowsRuntime(runtime, manifest);
  verify();
  for (const name of names) {
    const file = join(runtime, name);
    writeFileSync(file, name + '!');
    assert.throws(verify, /Wrong runtime checksum/);
    rmSync(file);
    assert.throws(verify, /Missing or duplicate runtime/);
    writeFileSync(file, name);
  }
  assert.throws(() => verifyWindowsRuntime(runtime, manifest + manifest), /duplicate runtime/);
  assert.throws(() => verifyWindowsRuntime(runtime, manifest.replace('node.exe', '../node.exe')), /Invalid Windows/);
  writeFileSync(join(runtime, 'opencl/extra.dll'), 'unexpected');
  assert.throws(verify, /Unexpected runtime files: opencl\/extra\.dll/);
});

test('package verification requires every Studio asset exactly once, including imported modules', t => {
  const { entries, save, verify } = fixture(t);
  assert.throws(verify, /web\.sha256/);
  save(entries);
  verify();
  save(entries.filter(line => !line.includes('imported.mjs')));
  assert.throws(verify, /Missing.*imported\.mjs/);
  save([...entries, entries[1]]);
  assert.throws(verify, /duplicate.*studio\.mjs/);
  save(['invalid']);
  assert.throws(verify, /Invalid web\.sha256/);
  save([entries[0].slice(0, 66) + '../outside', ...entries.slice(1)]);
  assert.throws(verify, /Invalid web\.sha256/);
  save(['0'.repeat(64) + entries[0].slice(64), ...entries.slice(1)]);
  assert.throws(verify, /Wrong Studio checksum/);
});

test('an extra file or an altered file cannot pass against a pinned checkout', t => {
  const { entries, save, packaged, verify } = fixture(t);
  save(entries);
  const extra = join(packaged, 'server/extra.js');
  writeFileSync(extra, 'unexpected');
  assert.throws(verify, /Unexpected or missing/);
  rmSync(extra);
  writeFileSync(join(packaged, 'server/server.js'), 'different');
  assert.throws(verify, /Differs from Git: server\/server\.js/);
  writeFileSync(join(packaged, 'server/server.js'), 'server/server.js 한글\n');
  writeFileSync(join(packaged, 'web/js/imported.mjs'), 'changed');
  const digest = createHash('sha256').update('changed').digest('hex');
  save(entries.map(line => line.includes('imported.mjs') ? digest + '  js/imported.mjs' : line));
  assert.throws(verify, /Differs from Git: web\/js\/imported\.mjs/);
});
