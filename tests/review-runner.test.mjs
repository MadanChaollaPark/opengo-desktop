import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { pinnedSource } from './package-resources.mjs';
import { runReview } from './review-runner.mjs';

test('the package benchmark reports a missing engine instead of waiting for setup that never started', async t => {
  const server = createServer((req, res) => {
    assert.equal(req.url, '/api/status');
    res.end(JSON.stringify({ engine: 'missing', setup: { running: false }, message: 'Model unavailable' }));
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port + '/';
  const child = spawn(process.execPath, [join(import.meta.dirname, 'review-runner.mjs'), origin], {
    timeout: 5000, windowsHide: true,
  });
  let log = '';
  child.stderr.on('data', chunk => { log += chunk; });
  assert.deepEqual(await once(child, 'close'), [1, null], log);
  assert.match(log, /Model unavailable/);
});

test('package reviews release their event stream and cancel only their own unfinished work', async t => {
  const root = join(import.meta.dirname, '..');
  const build = join(root, '.build');
  mkdirSync(build, { recursive: true });
  const resources = mkdtempSync(join(build, 'review-runner-'));
  t.after(() => rmSync(resources, { recursive: true, force: true, maxRetries: 3 }));
  pinnedSource(root, join(resources, 'opengo'));
  for (const mode of ['rejected', 'disconnected', 'aborted', 'engine failure', 'invalid visits',
    'missing final flag', 'no results', 'invalid last turn', 'complete', 'UTF-16', 'cli', 'long cli']) {
    await t.test(mode, async t => {
      let stream, closed, submitted;
      const cancelled = [];
      const controller = new AbortController();
      const server = createServer(async (req, res) => {
        if (req.url === '/api/status') return res.end('{"engine":"ready","backend":"eigen","katagoVersion":"1.18.1"}');
        if (req.url === '/api/settings') return res.end('{"maxTime":0,"numThreads":4,"model":"private-path"}');
        if (req.url === '/api/events') {
          stream = res;
          closed = once(res, 'close');
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('event: status\ndata: {}\n\n');
          return;
        }
        let data = '';
        for await (const chunk of req) data += chunk;
        const body = JSON.parse(data);
        if (req.url === '/api/terminate') {
          cancelled.push(body);
          res.end('{}');
          return;
        }
        assert.equal(req.url, '/api/analyze');
        submitted = body.id;
        if (mode === 'rejected') {
          res.writeHead(503);
          res.end('Engine unavailable');
        } else {
          res.end('{}');
          if (mode === 'aborted') controller.abort();
          else if (mode === 'disconnected') stream.end();
          else if (mode === 'engine failure') {
            stream.write('event: status\ndata: {"engine":"error","message":"Engine stopped"}\n\n');
          }
          else {
            stream.write('event: status\ndata: {"engine":"missing","setup":{"running":true}}\n\n');
            stream.write('event: status\ndata: {"engine":"starting"}\n\n');
            stream.write('event: status\ndata: {"engine":"ready"}\n\n');
            for (const turnNumber of body.analyzeTurns) {
              const visits = mode === 'invalid visits' ? '2' : turnNumber === 0 ? 1 : turnNumber === 1 ? 4 : 2;
              const result = { id: submitted, turnNumber, isDuringSearch: false,
                rootInfo: { visits, winrate: 0.5, scoreLead: 0 }, moveInfos: [] };
              if (mode === 'missing final flag') delete result.isDuringSearch;
              if (mode === 'no results') result.noResults = true;
              if (mode === 'invalid last turn' && turnNumber === body.analyzeTurns.at(-1)) result.moveInfos = null;
              if (mode === 'complete') {
                stream.write('event: analysis\ndata: ' + JSON.stringify({ ...result, isDuringSearch: true }) + '\n\n');
              }
              stream.write('event: analysis\ndata: ' + JSON.stringify(result) + '\n\n');
            }
          }
        }
      });
      t.after(() => {
        controller.abort();
        server.closeAllConnections();
        server.close();
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const origin = 'http://127.0.0.1:' + server.address().port + '/';
      if (mode === 'cli' || mode === 'long cli') {
        const long = mode === 'long cli';
        const child = spawn(process.execPath, [join(import.meta.dirname, 'review-runner.mjs'), origin,
          resources, join(import.meta.dirname, long ? 'long.sgf' : 'sample.sgf'), '2', long ? '200' : '16'],
          { timeout: 10000, windowsHide: true });
        let output = '', log = '';
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.on('data', chunk => { log += chunk; });
        assert.deepEqual(await once(child, 'close'), [0, null], log);
        const stats = JSON.parse(output.slice(output.indexOf('{')));
        assert.equal(stats.timeLimitSeconds, 0);
        assert.equal(stats.numThreads, 4);
        assert.equal(stats.meanVisits, long ? 2 : 2.06);
        assert.doesNotMatch(output + log, /private-path/);
        assert.doesNotMatch(output, /Review progress/);
        if (long) {
          assert.match(log, /Review progress 1\/201, 1 visits?, \d+ ms/);
          assert.match(log, /Review progress 100\/201, 2 visits, \d+ ms/);
          assert.match(log, /Review progress 201\/201, 2 visits, \d+ ms/);
          assert.ok(log.split('Review progress').length < 20);
        } else assert.doesNotMatch(log, /Review progress/);
        return;
      }
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(mode === 'engine failure' ? 2500 : 10000)]);
      const sample = join(import.meta.dirname, 'sample.sgf');
      let file = sample;
      if (mode === 'UTF-16') {
        file = join(resources, '한글.sgf');
        writeFileSync(file, '\uFEFF' + readFileSync(sample, 'utf8'), 'utf16le');
      }
      const review = runReview(origin, resources, file, 2, signal);
      if (mode === 'complete' || mode === 'UTF-16') {
        const stats = await review;
        assert.equal(stats.positions, 17);
        assert.equal(stats.visits, 2);
        assert.equal(stats.min, 1);
        assert.equal(stats.max, 4);
        assert.equal(stats.belowRequested, 1);
        assert.equal(stats.aboveRequested, 1);
        assert.equal(stats.meanVisits, 2.06);
        assert.ok(stats.positionsPerMinute > 0 && Number.isFinite(stats.positionsPerMinute));
      } else {
        const errors = { rejected: /Engine unavailable/, aborted: /abort/i, disconnected: /incomplete review/,
          'engine failure': /Engine stopped/, 'invalid visits': /Invalid visit count/,
          'missing final flag': /Invalid final result/, 'no results': /Invalid final result/,
          'invalid last turn': /Invalid final result for turn 16/ };
        await assert.rejects(review, errors[mode]);
      }
      assert.ok(submitted);
      assert.deepEqual(cancelled, ['rejected', 'complete', 'UTF-16'].includes(mode) ? [] : [{ id: submitted }]);
      const timeout = setTimeout(() => controller.abort(), 2000);
      try { await closed; } finally { clearTimeout(timeout); }
      if (mode !== 'aborted') assert.equal(controller.signal.aborted, false, 'Event stream leaked');
    });
  }
});
