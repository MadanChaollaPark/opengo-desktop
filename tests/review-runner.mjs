// Run using the packaged Node and web modules. Exercise the HTTP/SSE path,
// including shuffled final results and consecutive independent SGF segments.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export async function runReview(origin, resources, file, visits, signal) {
  const fromApp = name => import(pathToFileURL(join(resources, 'opengo/app/web/js', name)));
  const { parseSgf } = await fromApp('sgf.mjs');
  const { Game } = await fromApp('game.mjs');
  const { analysisSegments, reviewSwings } = await fromApp('review.mjs');
  const game = new Game(parseSgf(await readFile(file, 'utf8'))[0]);
  const line = game.line();
  const segments = analysisSegments(game, line);
  const results = new Map();
  const counts = [];
  let first;
  const start = performance.now();
  for (const segment of segments) {
    const id = randomUUID();
    const pending = new Set(segment.targets.keys());
    const query = { ...segment.body, id, maxVisits: visits, analyzeTurns: [...pending], includeOwnership: false, priority: 0 };
    const stream = await fetch(origin + 'api/events', { signal });
    assert.equal(stream.status, 200);
    const request = await fetch(origin + 'api/analyze', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(query), signal,
    });
    assert.equal(request.status, 200, await request.text());
    let buffered = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      const messages = (buffered + chunk).split('\n\n');
      buffered = messages.pop();
      for (const message of messages) {
        const [, type, payload] = /^event: (analysis|analysisError)\ndata: (.+)$/m.exec(message) ?? [];
        if (!payload) continue;
        const result = JSON.parse(payload);
        if (result.id !== id || result.isDuringSearch) continue;
        assert.equal(type, 'analysis', result.message);
        first ??= Math.round(performance.now() - start);
        assert.ok(pending.delete(result.turnNumber), 'unexpected or duplicate turn ' + result.turnNumber);
        const { visits: count, winrate, scoreLead } = result.rootInfo;
        assert.ok(count >= 1 && winrate >= 0 && winrate <= 1 && Number.isFinite(scoreLead));
        counts.push(count);
        for (const key of segment.targets.get(result.turnNumber)) results.set(key, result);
      }
      if (!pending.size) break;
    }
    assert.equal(pending.size, 0, 'incomplete review');
  }
  const ms = Math.round(performance.now() - start);
  const swings = reviewSwings(line, results, game.size.width, game.size.height);
  return { positions: counts.length, swings: swings.length, visits, min: Math.min(...counts),
    max: Math.max(...counts), firstMs: first, ms };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [, , origin, resources, file, visits = '125'] = process.argv;
  const signal = AbortSignal.timeout(45 * 60 * 1000);
  let state;
  do {
    state = await fetch(origin + 'api/status', { signal }).then(r => r.json());
    assert.notEqual(state.engine, 'error', state.message);
    if (state.engine !== 'ready') await delay(500, undefined, { signal });
  } while (state.engine !== 'ready');
  console.log(state.backend, state.katagoVersion, JSON.stringify(await runReview(origin, resources, file, Number(visits), signal)));
}
