// Compare a Windows ZIP and a mounted Mac image with the pinned Git bundle.
// Run on the Mac build host before distributing the pair.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [mac, zip] = process.argv.slice(2);
assert.ok(mac && zip, 'Expected paths to OpenGo.app and the Windows ZIP');
const tmp = mkdtempSync(join(tmpdir(), 'OpenGo verify '));
const repo = resolve(import.meta.dirname, '..');
const pin = readFileSync(join(repo, 'vendor/opengo.commit'), 'utf8').trim();
const read = file => readFileSync(file);
function files(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory()).map(entry => join(entry.parentPath, entry.name).slice(dir.length + 1)).sort();
}
function checkPe(file, subsystem) {
  const binary = read(file);
  assert.equal(binary.subarray(0, 2).toString(), 'MZ');
  const pe = binary.readUInt32LE(60);
  assert.equal(binary.readUInt32LE(pe), 0x4550);
  assert.equal(binary.readUInt16LE(pe + 4), 0x8664, file + ' must be x64');
  assert.equal(binary.readUInt16LE(pe + 24), 0x20b, file + ' must be PE32+');
  assert.equal(binary.readUInt16LE(pe + 24 + 68), subsystem, file + ' subsystem');
}
try {
  const source = join(tmp, 'source');
  execFileSync('git', ['clone', '--quiet', '--no-checkout', join(repo, 'vendor/opengo.bundle'), source]);
  execFileSync('git', ['-C', source, 'checkout', '--quiet', pin, '--', 'app/server', 'app/web']);
  const paths = files(join(source, 'app'));
  execFileSync('unzip', ['-q', resolve(zip), '-d', tmp]);
  const win = join(tmp, 'OpenGo');
  checkPe(join(win, 'OpenGo.exe'), 2);
  checkPe(join(win, 'runtime/node.exe'), 3);
  for (const backend of ['opencl', 'eigen']) {
    const dir = join(win, 'runtime', backend);
    checkPe(join(dir, 'katago.exe'), 3);
    for (const lib of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'bz2.dll', 'z.dll', 'zip.dll']) {
      assert.ok(read(join(dir, lib)).length > 0);
    }
  }
  execFileSync('codesign', ['--verify', '--deep', '--strict', mac]);
  for (const file of ['MacOS/OpenGo', 'Helpers/katago', 'Helpers/katago-cpu', 'Helpers/node']) {
    const path = join(mac, 'Contents', file);
    const version = execFileSync('xcrun', ['vtool', '-show-build', path], { encoding: 'utf8' }).match(/minos\s+(\d+\.\d+)/);
    assert.ok(version && +version[1] <= 14, file + ' deployment target');
  }
  for (const dir of [join(mac, 'Contents/Resources'), join(win, 'resources')]) {
    assert.equal(read(join(dir, 'upstream.commit')).toString().trim(), pin);
    assert.deepEqual(read(join(dir, 'desktop-server.cjs')), read(join(repo, 'src/desktop-server.cjs')));
    const hash = createHash('sha256').update(read(join(dir, 'model.bin.gz'))).digest('hex');
    assert.equal(hash, '9d7a6afed8ff5b74894727e156f04f0cd36060a24824892008fbb6e0cba51f1d');
    const actual = join(dir, 'opengo/app');
    assert.deepEqual(files(actual), paths);
    for (const file of paths) assert.ok(read(join(actual, file)).equals(read(join(source, 'app', file))), file);
  }
  console.log('Verified both packages and ' + paths.length + ' files per platform at ' + pin);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
