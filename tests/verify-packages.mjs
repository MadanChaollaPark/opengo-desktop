// Compare a Windows ZIP and a mounted Mac image, or check Windows independently.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pinnedSource, regularFile as read, verifyResources, verifyWindowsRuntime } from './package-resources.mjs';
import { unpackWindows } from './package-archive.mjs';

const [target, artifact] = process.argv.slice(2);
const directoryOnly = target === '--windows-dir';
const windowsOnly = directoryOnly || target === '--windows-zip';
assert.ok(target && artifact && process.argv.length === 4 && (windowsOnly || !target.startsWith('-')),
  'Expected OpenGo.app and a Windows ZIP, --windows-zip and a ZIP, or --windows-dir and an extracted folder');
const tmp = mkdtempSync(join(tmpdir(), 'OpenGo verify '));
const repo = resolve(import.meta.dirname, '..');

function checkPe(file, subsystem) {
  const binary = read(file);
  assert.equal(binary.subarray(0, 2).toString(), 'MZ');
  const pe = binary.readUInt32LE(60);
  assert.equal(binary.readUInt32LE(pe), 0x4550);
  assert.equal(binary.readUInt16LE(pe + 4), 0x8664, file + ' must be x64');
  assert.equal(binary.readUInt16LE(pe + 24), 0x20b, file + ' must be PE32+');
  assert.equal(binary.readUInt16LE(pe + 24 + 68), subsystem, file + ' subsystem');
}

function verifyWindows(win) {
  verifyWindowsRuntime(join(win, 'runtime'), read(join(repo, 'scripts/windows-runtime.sha256')).toString());
  checkPe(join(win, 'OpenGo.exe'), 2);
  checkPe(join(win, 'runtime/node.exe'), 3);
  for (const backend of ['opencl', 'eigen']) {
    const dir = join(win, 'runtime', backend);
    checkPe(join(dir, 'katago.exe'), 3);
  }
}

function verifyMac(mac) {
  execFileSync('codesign', ['--verify', '--deep', '--strict', mac]);
  for (const file of ['MacOS/OpenGo', 'Helpers/katago', 'Helpers/katago-cpu', 'Helpers/node']) {
    const path = join(mac, 'Contents', file);
    const version = execFileSync('xcrun', ['vtool', '-show-build', path], { encoding: 'utf8' }).match(/minos\s+(\d+\.\d+)/);
    assert.ok(version && +version[1] <= 14, file + ' deployment target');
  }
}

try {
  const win = directoryOnly ? resolve(artifact) : await unpackWindows(resolve(artifact), join(tmp, 'windows'));
  const pinned = pinnedSource(repo, join(tmp, 'source'));
  verifyWindows(win);
  verifyResources(join(win, 'resources'), pinned);
  if (!windowsOnly) {
    verifyMac(target);
    verifyResources(join(target, 'Contents/Resources'), pinned);
  }
  const label = directoryOnly ? 'extracted Windows package' : windowsOnly ? 'Windows ZIP' : 'both packages';
  console.log('Verified ' + label + ' with ' + pinned.paths.length + ' pinned app files at ' + pinned.pin);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
