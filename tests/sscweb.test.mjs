import test from 'node:test';
import assert from 'node:assert/strict';
import { positionTrack } from '../web/orbits/sscweb.js';
import { sampleTrack } from '../web/states.js';

const start = Date.UTC(2026, 10, 20);
const minutes = m => start + m * 60000;
const dates = offsets => offsets.map(m => new Date(minutes(m)).toISOString());

test('SSCWeb keeps gaps and missing samples out of the Hermite track', () => {
  const epochs = [0, 1, 2, 4, 5, 6, 7, 8];
  const x = [1000, 1060, 1120, 7000, 7060, -1e31, 9000, 9060];
  const track = positionTrack('test', dates(epochs), [x, epochs.map(() => 0), epochs.map(() => 0)], 60, start, minutes(8));
  assert.deepEqual(track.segments.map(s => [s.n, s.join]), [[3, 'start'], [2, 'gap'], [2, 'gap']]);
  const state = new Float64Array(6);
  for (const t of [3, 6]) assert.equal(sampleTrack(track, minutes(t), state), null);
  sampleTrack(track, minutes(1.5), state);
  assert.ok(Math.abs(state[0] - 1090) < 1e-8);
  assert.ok(Math.abs(state[3] - 1) < 1e-12);
  assert.ok(Math.abs(state[4] + 7.078279744199197e-8) < 1e-15);
});

test('SSCWeb rejects incomplete and unordered coordinate series', () => {
  assert.throws(() => positionTrack('test', dates([0, 1]), [[1], [2], [3]], 60, start, minutes(1)), /incomplete/);
  assert.throws(() => positionTrack('test', dates([1, 0]), [[1, 2], [3, 4], [5, 6]], 60, start, minutes(1)), /unordered/);
});

