import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkZipEntries, verifyChecksum } from './package-archive.mjs';

test('archive checksums bind exactly one complete filename and digest before extraction', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'OpenGo ZIP '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = 'OpenGo 한글.zip';
  const file = join(dir, name);
  const data = Buffer.alloc(200000, 31);
  const digest = createHash('sha256').update(data).digest('hex');
  const save = text => writeFileSync(file + '.sha256', text);
  writeFileSync(file, data);
  await assert.rejects(verifyChecksum(file), /ENOENT/);
  const valid = digest + '  ' + name + '\n';
  save(valid);
  await verifyChecksum(file);
  save(digest + ' *' + name + '\r\n');
  await verifyChecksum(file);
  save(digest + '  other.zip\n');
  await assert.rejects(verifyChecksum(file), /different archive/);
  for (const text of [valid + valid, 'invalid', '', digest.slice(0, 63) + '  ' + name]) {
    save(text);
    await assert.rejects(verifyChecksum(file), /one SHA-256/);
  }
  save(valid);
  writeFileSync(file, data.subarray(1));
  await assert.rejects(verifyChecksum(file), /checksum mismatch/);
});

test('ZIP listing rejects paths outside the app and collisions on Windows', () => {
  const ok = 'OpenGo/\r\nOpenGo/OpenGo.exe\r\nOpenGo/resources/web.sha256\r\n';
  checkZipEntries(ok);
  assert.throws(() => checkZipEntries('OpenGo/\n'), /does not contain/);
  assert.throws(() => checkZipEntries('OpenGo/OpenGo.exe/\n'), /does not contain/);
  for (const path of ['Extra.txt', '/OpenGo/Other', '../Other', 'OpenGo/../Other',
    'OpenGo//file', 'OpenGo/./file', 'OpenGo/dir\\name', 'OpenGo/drive:file', 'OpenGo/file.',
    'OpenGo/NUL.txt', 'OpenGo/com1/file']) {
    assert.throws(() => checkZipEntries(ok + path + '\n'), /Unexpected ZIP path/);
  }
  for (const path of ['OpenGo/OpenGo.exe', 'OpenGo/OPENGO.EXE', 'OpenGo/Resources/Web.sha256']) {
    assert.throws(() => checkZipEntries(ok + path + '\n'), /Duplicate ZIP path/);
  }
});
