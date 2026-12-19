// Run using the packaged Node and web modules. Exercise the HTTP/SSE path,
// including shuffled final results and consecutive independent SGF segments.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

function checkEngine(state) {
  if (state.engine === 'error' || (state.engine === 'missing' && !state.setup?.running)) {
    throw new Error(state.message || 'KataGo is unavailable. Run engine setup in Studio and retry.');
  }
}

export async function runReview(origin, resources, file, visits, signal, onProgress) {
  assert.ok(Number.isSafeInteger(visits) && visits > 0, 'Expected a positive integer visit target');
  const fromApp = name => import(pathToFileURL(join(resources, 'opengo/app/web/js', name)));
  const { parseSgfBytes } = await fromApp('sgf.mjs');
  const { Game } = await fromApp('game.mjs');
  const { analysisSegments, reviewSwings } = await fromApp('review.mjs');
  const game = new Game(parseSgfBytes(await readFile(file))[0]);
  const line = game.line();
  const segments = analysisSegments(game, line);
  const total = segments.reduce((sum, segment) => sum + segment.targets.size, 0);
  const results = new Map();
  const counts = [];
  let first;
  const start = performance.now();
  for (const segment of segments) {
    const id = randomUUID();
    const pending = new Set(segment.targets.keys());
    const query = { ...segment.body, id, maxVisits: visits, analyzeTurns: [...pending], includeOwnership: false, priority: 0 };
    const lifetime = new AbortController();
    const streamSignal = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
    let submitted = false;
    try {
      const stream = await fetch(origin + 'api/events', { signal: streamSignal });
      assert.equal(stream.status, 200);
      submitted = true;
      const request = await fetch(origin + 'api/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query), signal,
      });
      if (!request.ok) submitted = false;
      assert.equal(request.status, 200, await request.text());
      let buffered = '';
      for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
        const messages = (buffered + chunk).split('\n\n');
        buffered = messages.pop();
        for (const message of messages) {
          const [, type, payload] = /^event: (analysis|analysisError|status)\ndata: (.+)$/m.exec(message) ?? [];
          if (!payload) continue;
          const result = JSON.parse(payload);
          if (type === 'status') {
            checkEngine(result);
            continue;
          }
          if (result.id !== id) continue;
          assert.equal(type, 'analysis', result.message);
          if (result.isDuringSearch === true) continue;
          assert.ok(pending.has(result.turnNumber), 'unexpected or duplicate turn ' + result.turnNumber);
          assert.ok(result.isDuringSearch === false && !result.error && !result.noResults &&
            Array.isArray(result.moveInfos) && result.moveInfos.every(info => typeof info?.move === 'string'),
            'Invalid final result for turn ' + result.turnNumber);
          const { visits: count, winrate, scoreLead } = result.rootInfo ?? {};
          assert.ok(Number.isSafeInteger(count) && count >= 1, 'Invalid visit count for turn ' + result.turnNumber);
          assert.ok(Number.isFinite(winrate) && winrate >= 0 && winrate <= 1 && Number.isFinite(scoreLead));
          first ??= Math.round(performance.now() - start);
          pending.delete(result.turnNumber);
          counts.push(count);
          onProgress?.(counts.length, total, count, Math.round(performance.now() - start));
          for (const key of segment.targets.get(result.turnNumber)) results.set(key, result);
        }
        if (!pending.size) break;
      }
      assert.equal(pending.size, 0, 'incomplete review');
    } finally {
      // A rejected POST leaves the stream unread. Also release this query
      // if the response was lost or the caller stopped a benchmark early.
      lifetime.abort();
      if (submitted && pending.size) {
        try {
          const response = await fetch(origin + 'api/terminate', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id }), signal: AbortSignal.timeout(2000),
          });
          await response.body?.cancel();
        } catch { /* Preserve the original failure if the server disappeared. */ }
      }
    }
  }
  const elapsed = performance.now() - start;
  assert.ok(counts.length, 'No positions were reviewed');
  const swings = reviewSwings(line, results, game.size.width, game.size.height);
  return {
    positions: counts.length, swings: swings.length, visits,
    min: Math.min(...counts), max: Math.max(...counts),
    meanVisits: Number((counts.reduce((sum, count) => sum + count, 0) / counts.length).toFixed(2)),
    belowRequested: counts.filter(count => count < visits).length,
    aboveRequested: counts.filter(count => count > visits).length,
    positionsPerMinute: Number((counts.length * 60000 / elapsed).toFixed(2)),
    firstMs: first, ms: Math.round(elapsed),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , origin, resources, file, visits = '125', expectedMoves] = process.argv;
  const signal = AbortSignal.timeout(45 * 60 * 1000);
  let state;
  do {
    const response = await fetch(origin + 'api/status', { signal });
    assert.equal(response.status, 200, 'Could not read engine status');
    state = await response.json();
    checkEngine(state);
    if (state.engine !== 'ready') await delay(500, undefined, { signal });
  } while (state.engine !== 'ready');
  const settings = await fetch(origin + 'api/settings', { signal });
  assert.equal(settings.status, 200, 'Could not read benchmark settings');
  const { maxTime: timeLimitSeconds, numThreads } = await settings.json();
  let lastReport = 0;
  const stats = await runReview(origin, resources, file, Number(visits), signal, (done, total, count, elapsed) => {
    if (total <= 50) return;
    if (done === 1 || done === total || done % 25 === 0 || elapsed - lastReport >= 60000) {
      lastReport = elapsed;
      console.error(`Review progress ${done}/${total}, ${count} ${count === 1 ? 'visit' : 'visits'}, ${elapsed} ms`);
    }
  });
  if (expectedMoves !== undefined) {
    assert.equal(stats.positions, Number(expectedMoves) + 1, 'Unexpected number of reviewed positions');
    assert.equal(stats.swings, Number(expectedMoves), 'Unexpected number of move evaluations');
  }
  console.log(state.backend, state.katagoVersion, JSON.stringify({ ...stats, timeLimitSeconds, numThreads }));
}
