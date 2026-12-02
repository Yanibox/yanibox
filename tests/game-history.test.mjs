import test from 'node:test';
import assert from 'node:assert/strict';
import { dayIntervals, historyGames, historyTotals, mergeHistory, mergeSegments } from '../game-history-data.mjs';
import { recordSample } from '../scripts/twitch-game-history.mjs';
import { matchAverages } from '../scripts/game-metadata.mjs';

const sample = (category, uptime, streamId = '123') => ({ category, uptime, streamId, gameId: '42', maxGap: 150 });
test('minute samples preserve legacy totals and auto covers, with category switches', () => {
  let state = recordSample({ seconds: { dune: 120 } }, sample('Dune', 100), 1000);
  state = recordSample(state, sample('Dune', 160), 1060);
  state = recordSample(state, sample('Just Chatting', 220), 1120);
  state = recordSample(state, sample('Just Chatting', 280), 1180);
  assert.equal(state.seconds.dune, 240);
  assert.equal(state.seconds.justchatting, 60);
  assert.equal(state.categories.dune.name, 'Dune');
  assert.match(state.categories.dune.poster, /42-285x380/);
  assert.equal(state.segments.length, 2);
});
test('outages, clock reversal, offline periods and different streams do not invent time', () => {
  const first = recordSample({}, sample('Dune', 100), 1000);
  assert.equal(recordSample(first, sample('Dune', 99), 999), first);
  const afterGap = recordSample(first, sample('Dune', 1000), 1900);
  assert.equal(afterGap.segments.length, 0);
  const nextStream = recordSample(first, sample('Dune', 160, '456'), 1060);
  assert.equal(nextStream.segments.length, 0);
  const offline = recordSample(first, null, 1060);
  assert.equal(offline.segments.length, 0);
  assert.equal(recordSample(offline, sample('Dune', 220), 1120).segments.length, 0);
});
test('segments split at Moscow midnight with exact day totals and date filters', () => {
  const start = Date.parse('2026-12-02T23:30:00+03:00') / 1000;
  const segments = [{ category: 'dune', start, end: start + 7200, streamId: '1' }];
  assert.deepEqual(dayIntervals(segments).map(s => [s.day, s.seconds]), [['2026-12-02', 1800], ['2026-12-03', 5400]]);
  const history = { categories: { dune: { name: 'Dune' } }, segments, seconds: { dune: 7200 } };
  const [game] = historyGames(history, [{ title: 'Dune', twitchCategory: 'Dune', averageMinutes: 100 }], '2026-12-03', '2026-12-03');
  assert.equal(game.seconds, 5400); assert.equal(game.averageMinutes, 100); assert.equal(game.days, 1);
  const [beforeMidnight] = historyGames(history, [], '2026-12-02', '2026-12-02');
  assert.equal(new Date((beforeMidnight.lastAt + 10800) * 1000).toISOString().slice(0, 10), '2026-12-02');
});
test('CAS retry merges overlapping intervals once and preserves remote games', () => {
  const a = { category: 'dune', streamId: '1', start: 100, end: 200 };
  const b = { ...a, start: 150, end: 250 };
  const remote = { version: 2, segments: [a], categories: { dune: { name: 'Dune' } }, legacySeconds: { dune: 20 } };
  const local = { version: 2, segments: [b, { category: 'other', streamId: '2', start: 300, end: 360 }], legacySeconds: { dune: 20 } };
  const merged = mergeHistory(remote, local);
  assert.equal(merged.seconds.dune, 170); assert.equal(merged.seconds.other, 60);
  assert.deepEqual(mergeHistory(merged, local).seconds, merged.seconds);
  assert.equal(mergeSegments([a], [b]).length, 1);
});
test('metadata never treats dataset IGDB ID as HLTB ID; exact title match and CSV quotes', () => {
  const csv = 'id,name,summary,main\n42,"Dune, Part II","one\nline",12.5\n43,Dune 3,x,20\n';
  const result = matchAverages(csv, ['Dune, Part II', 'Dune']);
  assert.equal(result.dunepartii.averageMinutes, 750);
  assert.equal(result.dunepartii.hltbId, undefined);
  assert.equal(result.dune, undefined);
});
test('unclassified archives never count as game time; old totals still work', () => {
  const state = { seconds: { dune: 300 }, archives: [{ duration: '5h', id: '1' }] };
  assert.equal(historyGames(state)[0].seconds, 300);
  assert.deepEqual(historyTotals({}, []), {});
  assert.equal(historyGames(state, [], '2026-12-02').length, 0);
});
test('category named Constructor is counted as a normal game', () => {
  const first = recordSample({}, sample('Constructor', 100), 1000);
  assert.equal(historyGames(first)[0].seconds, 0);
  const next = recordSample(first, sample('Constructor', 160), 1060);
  assert.equal(next.seconds.constructor, 60);
});
