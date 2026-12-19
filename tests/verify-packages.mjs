// Check a mounted Mac app and a Windows ZIP together or independently.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pinnedSource, regularFile as read, verifyResources, verifySupportFiles, verifyWindowsRuntime } from './package-resources.mjs';
import { unpackWindows } from './package-archive.mjs';

const [target, artifact] = process.argv.slice(2);
const directoryOnly = target === '--windows-dir';
const windowsOnly = directoryOnly || target === '--windows-zip';
const macOnly = target === '--mac-app';
assert.ok(target && artifact && process.argv.length === 4 && (windowsOnly || macOnly || !target.startsWith('-')),
  'Expected OpenGo.app and a Windows ZIP, or one path after --mac-app, --windows-zip or --windows-dir');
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
  execFileSync('/bin/bash', [join(repo, 'scripts/verify-macos.sh'), join(mac, 'Contents'), '14.0']);
}

try {
  const pinned = pinnedSource(repo, join(tmp, 'source'));
  if (!macOnly) {
    const win = directoryOnly ? resolve(artifact) : await unpackWindows(resolve(artifact), join(tmp, 'windows'));
    verifyWindows(win);
    verifySupportFiles(repo, win, 'windows');
    verifyResources(join(win, 'resources'), pinned);
  }
  if (!windowsOnly) {
    const mac = resolve(macOnly ? artifact : target);
    verifyMac(mac);
    verifySupportFiles(repo, mac, 'mac');
    verifyResources(join(mac, 'Contents/Resources'), pinned);
  }
  const label = macOnly ? 'Mac app' : directoryOnly ? 'extracted Windows package' : windowsOnly ? 'Windows ZIP' : 'both packages';
  console.log('Verified ' + label + ' with ' + pinned.paths.length + ' pinned app files at ' + pinned.pin);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
