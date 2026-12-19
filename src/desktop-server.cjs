'use strict';

const { createHash } = require('node:crypto');
const { readdirSync, readFileSync, writeSync } = require('node:fs');
const { constants } = require('node:os');
const path = require('node:path');

if (!process.env.OPENGO_STATE_DIR || !process.env.OPENGO_KATAGO_EXECUTABLE) {
  console.error('The OpenGo launcher must supply its data directory and bundled KataGo path.');
  process.exit(1);
}

// Report startup failures even without a writable log. A closed launcher
// pipe must not mask the original error or change the exit status.
function reportFailure(line) {
  try {
    writeSync(1, line + '\n');
  } catch {}
}

function loadServer() {
  const serverPath = path.join(__dirname, 'opengo/app/server/server.js');
  try {
    return require(serverPath);
  } catch (error) {
    if (error?.code === 'MODULE_NOT_FOUND') reportFailure('OPENGO_MODULE_NOT_FOUND');
    // A compile error starts with the source path and line. Match the directory
    // literally first because the app's installation path can contain line breaks.
    const serverDir = path.dirname(serverPath) + path.sep;
    if (error instanceof SyntaxError && typeof error.stack === 'string' && error.stack.startsWith(serverDir)) {
      const source = error.stack.slice(serverDir.length).match(/^(.+\.c?js):\d+\n/)?.[1];
      if (source === 'server.js') {
        reportFailure('OPENGO_INVALID_SERVER_MODULE');
      } else if (source) {
        reportFailure('OPENGO_INVALID_SERVER_DEPENDENCY');
      }
    }
    throw error;
  }
}

function verifyStudio() {
  // A working HTTP listener alone cannot detect partially extracted ZIPs.
  // Check the small Studio files before announcing a URL or starting KataGo.
  const required = new Set(['index.html', 'css/studio.css', 'js/studio.mjs']);
  try {
    const web = path.join(__dirname, 'opengo/app/web');
    // Match the build's css/*.css and js/*.mjs globs. Keep the entry points
    // mandatory even when a damaged installation omits them from both lists.
    for (const [folder, suffix] of [['css', '.css'], ['js', '.mjs']]) {
      for (const file of readdirSync(path.join(web, folder))) {
        if (!file.startsWith('.') && file.endsWith(suffix)) required.add(folder + '/' + file);
      }
    }
    const manifest = readFileSync(path.join(__dirname, 'web.sha256'), 'utf8');
    for (const line of manifest.trimEnd().split(/\r?\n/)) {
      const entry = /^([a-f0-9]{64})  (index\.html|css\/[\w.-]+\.css|js\/[\w.-]+\.mjs)$/.exec(line);
      if (!entry) throw new Error('Invalid Studio checksum list.');
      const [, digest, name] = entry;
      if (!required.delete(name)) throw new Error('Duplicate or missing Studio file: ' + name);
      const data = readFileSync(path.join(web, name));
      if (!data.length || createHash('sha256').update(data).digest('hex') !== digest) {
        throw new Error('Damaged Studio file: ' + name);
      }
    }
    if (required.size) throw new Error('Incomplete Studio checksum list: ' + [...required].join(', '));
  } catch (error) {
    reportFailure('OPENGO_INVALID_WEB_ASSETS');
    throw error;
  }
}

function requireMethods(target, name, methods) {
  for (const method of methods) {
    if (typeof target?.[method] === 'function') continue;
    reportFailure('OPENGO_INVALID_SERVER_MODULE');
    throw new TypeError(`Invalid bundled server.js: ${name}.${method} must be a function.`);
  }
}

const serverModule = loadServer();
requireMethods(serverModule, 'exports', ['createServer']);
const { createServer } = serverModule;
const app = createServer();
// Once ready, the launcher opens the browser. Reject incomplete bundles before binding.
requireMethods(app, 'app', ['startEngine', 'startSetup', 'close']);
requireMethods(app.server, 'app.server', ['on', 'listen', 'address']);
verifyStudio();

const defaultPort = 17471;
const override = process.env.OPENGO_DESKTOP_PORT?.trim();
let preferredPort = Number(override ?? defaultPort);
// Invalid ports throw before the server's error handler can retry. Zero requests a free port.
if (override === '' || !Number.isInteger(preferredPort) || preferredPort < 0 || preferredPort > 65535) {
  console.warn('Ignoring invalid OPENGO_DESKTOP_PORT. Trying port ' + defaultPort + ' instead.');
  preferredPort = defaultPort;
}
const lastPort = Math.min(preferredPort + 9, 65535);
let port = preferredPort;
let ready = false;
let stopping = false;

function shutdown() {
  if (stopping) return;
  stopping = true;
  // A pending promise alone cannot keep Node alive. Only a resolved
  // app.close() below should tell the launcher that cleanup succeeded.
  process.once('beforeExit', () => {
    console.error('OpenGo local server shutdown did not complete.');
    process.exitCode = 1;
  });
  // Match Launcher.stopServer's grace period even if the launcher itself crashed.
  setTimeout(() => {
    console.error('OpenGo local server shutdown timed out after 8 seconds.');
    process.exit(1);
  }, 8000).unref();
  app.close().then(() => process.exit(), error => {
    console.error(error);
    process.exit(1);
  });
}

app.server.on('error', error => {
  // Once the launcher knows our address, a new port cannot repair a
  // runtime failure. Stop the engine and drain saves before reporting it.
  if (ready || stopping) {
    console.error('OpenGo local server failed:', error);
    process.exitCode = 1;
    return shutdown();
  }
  if (error.code === 'EADDRINUSE' && preferredPort > 0) {
    if (port < lastPort) {
      // The original listen callback is still waiting for the first successful bind.
      app.server.listen(++port, '127.0.0.1');
      return;
    }
    const range = port === preferredPort ? String(port) : preferredPort + '-' + port;
    console.error('OpenGo could not start its local server. Address in use: 127.0.0.1:' + range);
    reportFailure(`OPENGO_PORTS_BUSY ${preferredPort} ${port}`);
    process.exit(constants.errno.EADDRINUSE);
  }
  console.error('OpenGo could not start its local server:', error.message);
  if (error.syscall === 'listen') {
    if (error.code === 'EADDRNOTAVAIL') {
      reportFailure('OPENGO_LOOPBACK_UNAVAILABLE');
      process.exit(constants.errno.EADDRNOTAVAIL);
    }
    // EPERM is 1 on macOS, indistinguishable from a generic startup failure.
    if (error.code === 'EPERM' || error.code === 'EACCES') {
      reportFailure('OPENGO_LISTEN_DENIED');
      process.exit(constants.errno.EACCES);
    }
  }
  process.exit(1);
});

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// The launcher keeps the other end of the pipe open. Its exit also stops a
// server that would otherwise survive a launcher crash or a forced quit.
process.stdin.once('end', shutdown);
function launcherPipeLost(error) {
  if (stopping) return;
  console.error('OpenGo launcher pipe closed unexpectedly:', error?.message || 'no end-of-stream signal');
  process.exitCode = 1;
  shutdown();
}
process.stdin.on('error', launcherPipeLost);
process.stdin.once('close', () => launcherPipeLost());
process.stdin.resume();

app.server.listen(port, '127.0.0.1', () => {
  if (stopping) return;
  const actualPort = app.server.address().port;
  // A broken readiness pipe can be visible before stdin EOF. console.log
  // hides that failure and would start KataGo after the launcher is gone.
  try {
    writeSync(1, `OPENGO_READY http://127.0.0.1:${actualPort}/\n`);
  } catch {
    return shutdown();
  }
  ready = true;
  if (!app.startEngine()) app.startSetup();
});
