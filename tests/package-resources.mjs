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

export function verifyResources(dir, pinned) {
  assert.equal(readPin(join(dir, 'upstream.commit')), pinned.pin, 'Wrong packaged revision');
  assert.ok(regularFile(join(dir, 'desktop-server.cjs')).equals(pinned.bootstrap), 'Wrong desktop-server.cjs');
  const hash = digest(regularFile(join(dir, 'model.bin.gz')));
  assert.equal(hash, '9d7a6afed8ff5b74894727e156f04f0cd36060a24824892008fbb6e0cba51f1d', 'Wrong KataGo network');
  verifyApp(dir, pinned);
}
