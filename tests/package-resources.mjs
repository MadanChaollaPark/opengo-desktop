import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export function regularFile(file) {
  assert.ok(lstatSync(file).isFile(), file + ' must be a regular file');
  return readFileSync(file);
}

export function files(dir) {
  assert.ok(lstatSync(dir).isDirectory(), dir + ' must be a directory');
  const paths = [];
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const file = join(entry.parentPath, entry.name);
    assert.ok(entry.isFile() || entry.isDirectory(), 'Unexpected link or special file: ' + file);
    if (entry.isFile()) paths.push(relative(dir, file).split(sep).join('/'));
  }
  return paths.sort();
}

function readPin(file) {
  const value = regularFile(file).toString();
  assert.match(value, /^[0-9a-f]{40}(?:\r?\n)?$/, 'Invalid source pin: ' + file);
  return value.trim();
}

export function pinnedSource(repo, source) {
  const pin = readPin(join(repo, 'vendor/opengo.commit'));
  const bundle = join(repo, 'vendor/opengo.bundle');
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
  git('-c', 'fetch.fsckObjects=true', 'clone', '--quiet', '--no-checkout', '--branch', 'main', bundle, source);
  assert.equal(git('-C', source, 'rev-parse', '--verify', 'refs/heads/main'), pin,
    'The bundle tip must match vendor/opengo.commit');
  git('-C', source, '-c', 'core.autocrlf=false', 'checkout', '--quiet', pin, '--', 'app/server', 'app/web');
  return { pin, source, paths: files(join(source, 'app')), bootstrap: regularFile(join(repo, 'src/desktop-server.cjs')) };
}

function digest(data) {
  return createHash('sha256').update(data).digest('hex');
}

export function verifyWindowsExecutable(file, subsystem) {
  const binary = regularFile(file);
  assert.ok(binary.length >= 64, file + ' has a truncated DOS header');
  assert.equal(binary.subarray(0, 2).toString(), 'MZ', file + ' DOS signature');
  const pe = binary.readUInt32LE(60);
  const optional = pe + 24;
  assert.ok(optional <= binary.length, file + ' has a truncated PE header');
  assert.equal(binary.readUInt32LE(pe), 0x4550, file + ' PE signature');
  assert.equal(binary.readUInt16LE(pe + 4), 0x8664, file + ' must be x64');
  const count = binary.readUInt16LE(pe + 6);
  const size = binary.readUInt16LE(pe + 20);
  const sections = optional + size;
  assert.ok(size >= 112 && sections <= binary.length, file + ' has a truncated optional header');
  assert.equal(binary.readUInt16LE(optional), 0x20b, file + ' must be PE32+');
  assert.equal(binary.readUInt16LE(optional + 68), subsystem, file + ' subsystem');
  const headers = binary.readUInt32LE(optional + 60);
  const entry = binary.readUInt32LE(optional + 16);
  assert.ok(sections + count * 40 <= headers && headers <= binary.length, file + ' has a truncated section table');
  let hasEntry = false;
  let resources;
  for (let i = 0; i < count; i++) {
    const at = sections + i * 40;
    const length = binary.readUInt32LE(at + 16);
    if (!length) continue; // Uninitialized data occupies memory only.
    const offset = binary.readUInt32LE(at + 20);
    assert.ok(offset >= headers && offset + length <= binary.length, file + ' has a truncated section ' + (i + 1));
    const relativeEntry = entry - binary.readUInt32LE(at + 12);
    const executable = binary.readUInt32LE(at + 36) & 0x20000000;
    const mapped = binary.readUInt32LE(at + 8);
    if (binary.toString('latin1', at, at + 6) === '.rsrc\0') {
      resources = binary.subarray(offset, offset + Math.min(length, mapped));
    }
    if (executable && relativeEntry >= 0 && relativeEntry < Math.min(length, mapped)) hasEntry = true;
  }
  assert.ok(hasEntry, file + ' entry point must be in executable file data');
  return resources;
}

export function verifyWindowsLauncher(file, repo) {
  const resources = verifyWindowsExecutable(file, 2);
  const plist = regularFile(join(repo, 'src/Info.plist')).toString();
  const version = /<key>CFBundleShortVersionString<\/key>\s*<string>(\d+\.\d+\.\d+)<\/string>/.exec(plist)?.[1];
  assert.ok(version, 'Missing release version in Info.plist');

  // OpenGo.rc emits a single VERSIONINFO block. Its UTF-16 keys start
  // after three WORDs and values begin at the next DWORD boundary.
  const key = name => Buffer.from(name + '\0', 'utf16le');
  const align = n => Math.ceil(n / 4) * 4;
  const header = key('VS_VERSION_INFO');
  const start = (resources?.indexOf(header) ?? -1) - 6;
  assert.ok(start >= 0 && start % 4 === 0, file + ' missing VERSIONINFO');
  const size = resources.readUInt16LE(start);
  const fixed = align(6 + header.length);
  assert.ok(size >= fixed + 52 && start + size <= resources.length, file + ' truncated VERSIONINFO');
  const info = resources.subarray(start, start + size);
  assert.ok(info.readUInt16LE(2) === 52 && info.readUInt16LE(4) === 0 &&
    info.readUInt32LE(fixed) === 0xfeef04bd, file + ' invalid VS_FIXEDFILEINFO');
  for (const [name, offset] of [['FileVersion', 8], ['ProductVersion', 16]]) {
    // The major and build components are the high words of the two DWORDs.
    const parts = [2, 0, 6, 4].map(i => info.readUInt16LE(fixed + offset + i));
    assert.equal(parts.join('.'), version + '.0', file + ' numeric ' + name);
  }
  for (const [name, value] of Object.entries({
    ProductName: 'OpenGo', OriginalFilename: 'OpenGo.exe', FileVersion: version, ProductVersion: version,
  })) {
    const field = key(name);
    const at = info.indexOf(field, fixed + 52);
    assert.ok(at >= 6 && at % 4 === 2, file + ' missing ' + name);
    const from = align(at + field.length);
    const end = from + info.readUInt16LE(at - 4) * 2;
    const fieldEnd = at - 6 + info.readUInt16LE(at - 6);
    assert.ok(info.readUInt16LE(at - 2) === 1 && end <= fieldEnd && fieldEnd <= info.length, file + ' invalid ' + name);
    assert.equal(info.toString('utf16le', from, end), value + '\0', file + ' ' + name);
  }
}

export function verifyWindowsRuntime(runtime, manifest) {
  const pending = new Set(files(runtime));
  for (const line of manifest.trimEnd().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})  (node\.exe|(?:eigen|opencl)\/[\w.-]+\.(?:exe|dll))$/.exec(line);
    assert.ok(match, 'Invalid Windows runtime entry: ' + line);
    const [, hash, name] = match;
    assert.ok(pending.delete(name), 'Missing or duplicate runtime file: ' + name);
    assert.equal(digest(regularFile(join(runtime, name))), hash, 'Wrong runtime checksum: ' + name);
  }
  assert.equal(pending.size, 0, 'Unexpected runtime files: ' + [...pending].join(', '));
}

export function verifyApp(dir, { source, paths }) {
  const actual = join(dir, 'opengo');
  assert.deepEqual(files(actual), paths.map(file => 'app/' + file), 'Unexpected or missing OpenGo files');
  const remaining = new Map();
  for (const file of paths) {
    const data = regularFile(join(actual, 'app', file));
    assert.ok(data.equals(regularFile(join(source, 'app', file))), 'Differs from Git: ' + file);
    if (file.startsWith('web/')) {
      assert.ok(data.length, 'Empty Studio file: ' + file);
      remaining.set(file.slice(4), digest(data));
    }
  }
  const lines = regularFile(join(dir, 'web.sha256')).toString().replace(/\r?\n$/, '').split(/\r?\n/);
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  (index\.html|css\/[\w.-]+\.css|js\/[\w.-]+\.mjs)$/.exec(line);
    assert.ok(match, 'Invalid web.sha256 entry: ' + line);
    const [, hash, name] = match;
    assert.ok(remaining.has(name), 'Unexpected or duplicate Studio asset: ' + name);
    assert.equal(hash, remaining.get(name), 'Wrong Studio checksum: ' + name);
    remaining.delete(name);
  }
  assert.equal(remaining.size, 0, 'Missing from web.sha256: ' + [...remaining.keys()].join(', '));
}

function sameText(packaged, original) {
  const text = path => regularFile(path).toString('utf8').replaceAll('\r\n', '\n');
  assert.ok(text(packaged) === text(original), 'Outdated or changed package file: ' + packaged);
}

function checkDirectory(dir, names) {
  assert.ok(lstatSync(dir).isDirectory(), 'Expected a package directory: ' + dir);
  const expected = new Set(names);
  for (const file of readdirSync(dir)) {
    assert.ok(expected.delete(file), 'Unexpected package entry: ' + join(dir, file));
  }
  assert.equal(expected.size, 0, 'Missing from ' + dir + ': ' + [...expected].join(', '));
}

export function verifySupportFiles(repo, root, platform) {
  const windows = platform === 'windows';
  assert.ok(windows || platform === 'mac');
  const resources = join(root, windows ? 'resources' : 'Contents/Resources');
  if (windows) {
    sameText(join(root, 'sample.sgf'), join(repo, 'tests/sample.sgf'));
    sameText(join(root, 'README.txt'), join(repo, 'src/Windows.txt'));
  } else {
    sameText(join(root, 'Contents/Info.plist'), join(repo, 'src/Info.plist'));
    assert.ok(regularFile(join(resources, 'OpenGo.icns')).length, 'Missing app icon');
  }
  const licenses = join(resources, 'Licenses');
  for (const name of ['Network-License.txt', 'ThirdParty.txt']) {
    sameText(join(licenses, name), join(repo, 'src', name));
  }
  const specific = windows ? ['CLBlast', 'KataGo-README']
    : ['Abseil', 'Protobuf', 'UTF8-Range', 'KataGoCoreML', 'KataGoCoreML-Notice'];
  const notices = ['Eigen-BSD', 'Eigen-MPL2', 'Filesystem', 'Half', 'JSON', 'KataGo',
    'Node.js', 'SHA2', 'TCLAP', ...specific];
  for (const name of notices) {
    const file = join(licenses, name + '.txt');
    assert.ok(regularFile(file).toString().trim(), 'Empty bundled notice: ' + file);
  }
  if (windows) {
    // The runtime manifest and pinned source already cover the two nested
    // trees. Reject leftovers in the rest of the portable release as well.
    checkDirectory(root, ['OpenGo.exe', 'README.txt', 'sample.sgf', 'runtime', 'resources']);
    checkDirectory(resources, ['desktop-server.cjs', 'Licenses', 'model.bin.gz', 'opengo', 'upstream.commit', 'web.sha256']);
    checkDirectory(licenses, ['Network-License.txt', 'ThirdParty.txt', ...notices.map(name => name + '.txt')]);
  }
}

export function verifyResources(dir, pinned) {
  assert.equal(readPin(join(dir, 'upstream.commit')), pinned.pin, 'Wrong packaged revision');
  assert.ok(regularFile(join(dir, 'desktop-server.cjs')).equals(pinned.bootstrap), 'Wrong desktop-server.cjs');
  const hash = digest(regularFile(join(dir, 'model.bin.gz')));
  assert.equal(hash, '9d7a6afed8ff5b74894727e156f04f0cd36060a24824892008fbb6e0cba51f1d', 'Wrong KataGo network');
  verifyApp(dir, pinned);
}
