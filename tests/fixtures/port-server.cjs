'use strict';

const http = require('node:http');

exports.createServer = () => {
  const server = http.createServer();
  // Keep the trace visible when the test closes the readiness pipe.
  const bindOn = process.env.BIND_ON_STDIN;
  const trace = bindOn ? console.error : console.log;
  // Keep Node's listen callback registration and port validation. Replace
  // only the final bind so the tests never need to reserve ten local ports.
  server._listen2 = (address, port) => {
    trace('bind', address, port);
    if (port < Number(process.env.FREE_PORT)) {
      const code = process.env.BIND_ERROR || 'EADDRINUSE';
      const error = Object.assign(new Error(code), { code, syscall: process.env.ERROR_SYSCALL });
      process.nextTick(() => server.emit('error', error));
    } else {
      server.address = () => ({ port });
      const ready = () => server.emit('listening');
      if (bindOn) process.stdin.once(bindOn, ready);
      else process.nextTick(ready);
    }
  };
  const app = {
    server,
    startEngine() {
      trace('engine');
      if (process.env.LOST_STDIN) {
        const failure = process.env.LOST_STDIN === 'error' ? new Error('lifetime read failed') : undefined;
        process.nextTick(() => process.stdin.destroy(failure));
      }
      if (process.env.RUNTIME_ERROR) {
        const code = process.env.RUNTIME_ERROR;
        process.nextTick(() => server.emit('error', Object.assign(new Error(code), { code })));
      }
      return false;
    },
    startSetup() { trace('setup'); },
    async close() {
      if (bindOn || process.env.STALL_CLOSE || process.env.RUNTIME_ERROR || process.env.LOST_STDIN) trace('closing');
      if (process.env.STALL_CLOSE === 'idle') await new Promise(() => {});
      if (process.env.STALL_CLOSE) {
        // Measure from close(), independent of process startup and fixture setup.
        const start = performance.now();
        process.once('exit', () => {
          const elapsed = Math.round(performance.now() - start);
          require('node:fs').writeSync(2, 'cleanup took ' + elapsed + ' ms\n');
        });
        // Like an open connection, keep the event loop alive while close waits.
        await new Promise(resolve => setTimeout(resolve, 60000));
      }
    },
  };
  if (process.env.MISSING_APP_METHOD) delete app[process.env.MISSING_APP_METHOD];
  if (process.env.MISSING_SERVER_METHOD) server[process.env.MISSING_SERVER_METHOD] = undefined;
  return app;
};
