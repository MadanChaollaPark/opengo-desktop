'use strict';

const http = require('node:http');

exports.createServer = () => {
  const server = http.createServer();
  // Keep Node's listen callback registration and port validation. Replace
  // only the final bind so the tests never need to reserve ten local ports.
  server._listen2 = (address, port) => {
    console.log('bind', address, port);
    if (port < Number(process.env.FREE_PORT)) {
      const code = process.env.BIND_ERROR || 'EADDRINUSE';
      const error = Object.assign(new Error(code), { code, syscall: process.env.ERROR_SYSCALL });
      process.nextTick(() => server.emit('error', error));
    } else {
      server.address = () => ({ port });
      process.nextTick(() => server.emit('listening'));
    }
  };
  return {
    server,
    startEngine() { console.log('engine'); return false; },
    startSetup() { console.log('setup'); },
    async close() {
      if (process.env.STALL_CLOSE) {
        console.log('closing');
        // Like an open connection, keep the event loop alive while close waits.
        await new Promise(resolve => setTimeout(resolve, 60000));
      }
    },
  };
};
