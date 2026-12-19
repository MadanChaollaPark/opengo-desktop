import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export async function verifyChecksum(archive) {
  const sidecar = archive + '.sha256';
  assert.ok(lstatSync(archive).isFile(), 'Expected a regular archive: ' + archive);
  assert.ok(lstatSync(sidecar).isFile(), 'Expected a regular checksum file: ' + sidecar);
  const entry = /^([0-9a-f]{64}) [ *]([^\r\n]+)(?:\r?\n)?$/.exec(readFileSync(sidecar, 'utf8'));
  assert.ok(entry, 'Expected one SHA-256 entry in ' + sidecar);
  assert.equal(entry[2], basename(archive), 'Checksum names a different archive');
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  assert.equal(digest.digest('hex'), entry[1], 'Archive checksum mismatch: ' + archive);
}

export function checkZipEntries(listing) {
  const entries = new Set();
  let launcher = false;
  for (const line of listing.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const name = line.replace(/\/$/, '');
    const parts = name.split('/');
    assert.ok(parts[0] === 'OpenGo' && parts.every(part => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(part)
      && !part.endsWith('.') && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)),
    'Unexpected ZIP path: ' + line);
    if (line === 'OpenGo/OpenGo.exe') launcher = true;
    const key = name.toLowerCase();
    assert.ok(!entries.has(key), 'Duplicate ZIP path: ' + line);
    entries.add(key);
  }
  assert.ok(launcher, 'ZIP does not contain OpenGo/OpenGo.exe');
}

export async function unpackWindows(archive, destination) {
  await verifyChecksum(archive);
  const windows = process.platform === 'win32';
  const tool = windows ? 'tar.exe' : 'unzip';
  const run = args => execFileSync(tool, args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  checkZipEntries(run([windows ? '-tf' : '-Z1', archive]));
  mkdirSync(destination);
  run(windows ? ['-xf', archive, '-C', destination] : ['-q', archive, '-d', destination]);
  return join(destination, 'OpenGo');
}
