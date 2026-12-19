import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { pinnedSource } from './package-resources.mjs';
import { runReview } from './review-runner.mjs';

test('package reviews release their event stream and cancel only their own unfinished work', async t => {
  const root = join(import.meta.dirname, '..');
  const build = join(root, '.build');
  mkdirSync(build, { recursive: true });
  const resources = mkdtempSync(join(build, 'review-runner-'));
  t.after(() => rmSync(resources, { recursive: true, force: true, maxRetries: 3 }));
  pinnedSource(root, join(resources, 'opengo'));
  for (const mode of ['rejected', 'disconnected', 'aborted', 'complete']) {
    await t.test(mode, async t => {
      let stream, closed, submitted;
      const cancelled = [];
      const controller = new AbortController();
      const server = createServer(async (req, res) => {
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
          else for (const turnNumber of body.analyzeTurns) {
            const result = { id: submitted, turnNumber, rootInfo: { visits: 2, winrate: 0.5, scoreLead: 0 } };
            stream.write('event: analysis\ndata: ' + JSON.stringify(result) + '\n\n');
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
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      const review = runReview(origin, resources, join(import.meta.dirname, 'sample.sgf'), 2, signal);
      if (mode === 'complete') assert.equal((await review).positions, 17);
      else await assert.rejects(review, mode === 'rejected' ? /Engine unavailable/ :
        mode === 'aborted' ? /abort/i : /incomplete review/);
      assert.ok(submitted);
      assert.deepEqual(cancelled, ['rejected', 'complete'].includes(mode) ? [] : [{ id: submitted }]);
      const timeout = setTimeout(() => controller.abort(), 2000);
      try { await closed; } finally { clearTimeout(timeout); }
      if (mode !== 'aborted') assert.equal(controller.signal.aborted, false, 'Event stream leaked');
    });
  }
});
